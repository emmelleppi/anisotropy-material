# 06 — Performance, Ottimizzazioni & Profiling

## 1. Zero-Allocation Hot Paths (Regola #1 sul Main Thread)

Qualsiasi `new Vector3()`, `new Quaternion()`, `new Color()`, `new Matrix4()` o oggetto/array letterale dentro `update(dt)` / `render(dt)` crea pressione sul Garbage Collector causando micro-stutter da 8–20ms.

- **Scratch Pools a livello di modulo**:
  ```ts
  const _v0 = new Vector3();
  const _q0 = new Quaternion();
  const _m0 = new Matrix4();
  const _c0 = new Color();
  ```
- **Pre-allocazione strutture**: pool fissi per entità di gioco/fisica, flat `Float32Array`/`Int32Array` per solver e spatial hash.
- **Caching DOM Rects**: mai chiamare `getBoundingClientRect()` dentro il RAF — farlo solo al resize / `ResizeObserver`.

---

## 2. Eliminazione degli Stutter di Compilazione Pipeline

In WebGPU la compilazione WGSL → SPIR-V/MSL/DXIL può richiedere 5–30ms per pipeline:
- **`TaskQueue` / Frame-Sliced `compileAsync`**:
  - Durante l'ultimo 10–15% del preloader, esegue **1 solo task per frame**.
  - Forza temporaneamente `visible = true` su tutto il sotto-albero (altrimenti Three.js salta i mesh nascosti!), chiama `await renderer.compileAsync(obj, camera)`, poi ripristina la visibilità.
- **Async Warmup Anti-Crash su iOS**: drenare `queue.onSubmittedWorkDone()` tra i frame di warmup su iOS Safari e saltare compute dispatch finché le pipeline async non sono pronte.

---

## 3. GPU-Driven Culling, 2-Dispatch SRAM Hi-Z & Early-Z / TBDR HSR

### 3.1 2-Dispatch SRAM Hi-Z Single-Pass Downsampler (SPD) + Indirect Culling
- Costruisce una piramide conservative-MAX depth a 8 mip (`512×256 → 4×2`) in **un unico buffer flat `R32F` da 0.68 MB** (`offset(lod) = (524288 - (524288 >> (lod*2))) / 3`) usando `1.3 KB` di `workgroupArray` SRAM (5 mip in dispatch 1, 3 mip in dispatch 2).
- **3-Stage Culling + Stream Compaction + Vertex Pre-Transform**:
  1. Frustum cull con padding.
  2. Previous-frame Hi-Z occlusion cull (4 letture array dirette, **0 sampler!**).
  3. Volumetric interior occlusion cull.
  4. `atomicAdd(indirect[1], 1)` compatta `visibleIndices` e pre-trasforma `mvPos` + motion vector **1× per istanza visibile invece di N× vertici** → `drawIndexedIndirect` + early-exit nel lighting compute (`instanceIndex >= visibleCount`) tagliando il 50–65% del lavoro GPU!
- **GPU Cutaway / Vertex-Stage Culling**: collassare istanze invisibili o parti nascoste fuori frustum (`clip = vec4(0, 0, 2, 1)`) direttamente nel vertex shader prima della rasterizzazione.

### 3.2 Sbloccare Early-Z & Apple Silicon TBDR HSR
- **Dome-12 vs Billboard Quad con `Discard` + `frag_depth`**: su sciami densi di sfere/particelle, `discard` e `depthNode` disabilitano Early-Z e TBDR Hidden Surface Removal su Apple Silicon / mobile! Usare una calotta frontale a 13 vertici / 12 triangoli (**zero `Discard`, zero `frag_depth`**) sblocca completamente l'hardware Early-Z mantenendo normali analitiche esatte.
- **Draw-Order Front-to-Back**: disegnare prima oggetti in primo piano / erba (con sweep front-to-back) o un depth pre-pass (`colorWrite: false`), poi terreno (`renderOrder = 1`), e infine sky dome (`renderOrder = 2`, `depthWrite: false`, depth-tested contro `1.0`) così lo sky shader gira solo sui pixel di cielo visibili.

---

## 4. Budget Pixel, Rispetto Limiti WebGPU & Riduzione Draw Call

| Leva | Valore Consigliato | Effetto |
|---|---|---|
| **DPR Cap (statico)** | `Math.min(1.5, devicePixelRatio)` | Taglia fino al 56% dei pixel su display 3× senza blur dinamico |
| **Pixel Budget (statico)** | `2560×1440` desktop, `1.0 MP` mobile | Protegge 4K/ultrawide e budget termico mobile al solo resize |
| **Risoluzione Adattativa** | **VIETATA (default)** | **Mai** scalare DPR/risoluzione a runtime in base agli FPS (salvo richiesta esplicita): ottimizzare shader, draw call e pass a half/quarter-res invece di sfocare lo schermo |
| **Half/Quarter-Res FX** | Bokeh `1/2`, GI `1/2`, GTAO `1/2`, SSR `0.25×` L2-cached, ScreenPaint `1/4`, Live IBL `1/16` | Riduce costo fragment del 75%–99% |
| **Storage Buffers/Stage** | **`≤ 8`** (target `≤ 6`) | Rispetta baseline WebGPU; usa `uvec4`/`uvec2` (`f16x3`, `snorm16`, `unorm8x4`, ottaedro 16-bit) + PCG32 ALU |
| **Textures/Stage** | **`≤ 16`** | Usa `CompressedArrayTexture` e sposta blue noise / SDF shadow map in storage buffer |
| **Workgroup SRAM** | **`≤ 16 KB`** | Verifica sempre il footprint di `workgroupArray` |

### Riduzione Draw Call & Bandwidth
1. **Instancing & Buffer Sharing**: raggruppare centinaia/migliaia di istanze in 1 `InstancedMesh` / `drawIndexedIndirect`; condividere direttamente gli `InstancedBufferAttribute` tra mesh affini; usare 1 `PlaneGeometry(1, 1)` condivisa per tutte le card/sprite.
2. **K-Blade Instance Packing**: su GPU mobile con SIMD 32-wide, impacchettare 2–3 piccole geometrie per istanza (18–27 vertici) evita la sottoutilizzazione dei lane vertex shader.
3. **Partial Buffer Uploads (`addUpdateRange`)**: per buffer CPU→GPU dinamici, impostare `instanceCount = activeCount` e `attr.addUpdateRange(0, activeCount * itemSize)` per trasferire solo i byte attivi.
4. **Multi-Material Batching (`_part` attribute)** e **Reflection Pass Proxy Swapping** (`skipReflection` / `onlyReflection` con proxy a 1 triangolo e metà risoluzione su mobile).
5. **Interleaved Low-Frequency Passes**: alternare pass lenti tra frame pari e dispari (es. caustics ogni 2–4 frame pari, trail ogni 4 frame dispari, LightField ogni 2 frame).
6. **Single Batched Compute Submit**: `backend.enqueueCompute(...)` → un solo `renderer.compute(queue)` per frame.
7. **GPU Visibility Mesh Optimizer** (tool offline per camere su percorso vincolato): renderizza ID triangolo in `R32I` con jitter subpixel + test visibilità Monte Carlo per rimuovere dalla geometria i triangoli mai visibili.

---

## 5. Stabilità iOS Safari/WebKit, VRAM & DOM Hygiene

- **iOS WebKit `deferDestroy()`** (`src/engine/backends/three-webgpu/deferDestroy.ts`): differisce `GPUTexture.destroy()` e `GPUBuffer.destroy()` a `device.queue.onSubmittedWorkDone()`, prevenendo crash GPU-process su iOS quando render target o buffer vengono ricreati in volo.
- **`releaseAfterUpload(texture)`**: azzera `texture.image.data = null` dopo l'upload su GPU per liberare decine di MB di JS heap su iOS Safari.
- **Dispose immediato delle sorgenti intermedie**: dopo channel packing, RGBM decode o PMREM bake, chiamare subito `.dispose()` sulle sorgenti.
- **DOM Compositor Hygiene**: `visibility: hidden` su sezioni fuori viewport; `filter: none` appena un `blur(0px)` termina per rilasciare layer compositor.

---

## 6. Profiling & Verifica

- **Telemetry HUD (`?stats`)**: FPS rolling, frame-time CPU (`performance.now()`), draw call, triangoli e **GPU ms hardware** via `trackTimestamp` + polling async ogni 12 frame (`resolveTimestampsAsync`, evitando l'overflow del pool da 2048 query di Three.js).
- **Emulatore Mobile su Desktop**: in test, filtrare le feature `requestDevice` al sottoinsieme mobile (ETC2/ASTC, no BC, no `float32-filterable`) e verificare con `?backend=webgl` il fallback WebGL2.
- **Audit Offline**: `gltf-transform inspect` sui `.glb`, validazione statica WGSL e test di parità numerica CPU-vs-GPU per simulazioni critiche.

---

## 7. Misurare: `pnpm bench`

`pnpm bench` compila e misura la build servita: 120 frame di warm-up, poi 3 giri da 300. Per confrontare varianti ripeti `--query`; le flag di sviluppo richiedono il server Vite:

```bash
pnpm bench --query "" --query "scale=0.5"
node scripts/bench.mjs --dev --query "aa=smaa" --query "aa=taa"
```

- **Fallisce solo per** errori, cambi di risoluzione o risorse GPU create dopo il warm-up. I tempi dipendono dalla macchina e non hanno soglie.
- **Confronta solo casi della stessa esecuzione** e guarda la forchetta fra i giri: se due casi si sovrappongono, la differenza non è dimostrata. Su scene leggere la GPU abbassa la frequenza e i tempi oscillano di circa 1 ms.
- **`empty` e `clear`** sono il minimo dell'ambiente: animazione vuota e un solo clear. Chrome headless è limitato a 60 Hz.
- **Tempo GPU di un frame**: dall'inizio del primo pass alla fine dell'ultimo. I pass possono sovrapporsi, quindi le durate non si sommano.
- **Memoria**: solo buffer e texture WebGPU espliciti, senza canvas e driver. In WebGL2 tempi GPU e memoria non sono disponibili.
- Un viewport da telefono sul computer è un'emulazione: per i dispositivi mobili serve la prova reale.
