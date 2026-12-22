# 08 — Strategia WebGPU & Architettura Multi-Backend

> **Obiettivo:** usare oggi **Three.js WebGPU (`three/webgpu` + `three/tsl`)** massimizzando velocità produttiva e compatibilità (fallback WebGL2 automatico), mantenendo un confine architetturale pulito per adottare domani **TypeGPU**, **vgpu** o **WebGPU nativo (WGSL)** senza riscrivere il motore applicativo.

---

## 1. Confine Architetturale: Core Agnostico vs `RenderBackend`

```text
src/engine/
├── core/        (Engine, Settings, Capabilities, Signal, TaskQueue)   ← 0 dipendenze GPU
├── math/        (math, ease)                                          ← 0 dipendenze GPU
├── motion/      (SecondOrderDynamics, BrownianMotion, Tween)          ← 0 dipendenze GPU
├── input/       (InputManager, ScrollManager)                         ← 0 dipendenze GPU
├── assets/      (AssetManager)                                        ← 0 dipendenze GPU
├── debug/       (DebugGui, StatsOverlay)                              ← 0 dipendenze GPU
└── backends/
    ├── RenderBackend.ts            ← Contratto comune (interfaccia TS strict)
    ├── three-webgpu/               ← Implementazione attuale (default: WebGPU + TSL + GltfAssetLoader)
    ├── typegpu/                    ← [Futuro] Shader & compute type-safe in TS con TypeGPU
    ├── vgpu/                       ← Da copiare da `examples/vgpu/src/vgpu/` (esempio isolato e funzionante)
    └── native-webgpu/              ← [Futuro] GPUDevice + GPURenderPipeline + WGSL puro
```

### Contratto `RenderBackend`
Ogni backend implementa:
- `readonly kind: BackendKind` (`'three-webgpu' | 'typegpu' | 'vgpu' | 'native-webgpu'`)
- `readonly isWebGPU: boolean`
- `init(options: BackendInitOptions): Promise<void>`
- `resize(viewport: ViewportMetrics): void`
- `preUpdate(dt: number): void`
- `render(dt: number): void`
- `compile?(target?: unknown): Promise<void>`
- `blendPostProfile?(profile: Partial<PostProfileConfig>, weight: number): void`
- `getPostProfile?(): PostProfileConfig`
- `getStats(): BackendStats`
- `dispose(): void`

**Regola aurea:** tutto ciò che vive in `core/`, `math/`, `motion/`, `input/`, `assets/`, `debug/` usa tipi primitivi o interfacce math proprie (`Vec2Like`, `Vec3Like`, `QuatLike`), **mai** `import * as THREE from 'three'`. Cambiare backend significa implementare solo `backends/<nuovo>/` e la scena, preservando il 100% di lifecycle, scroll, input, camera math, springs, asset loader e debug UI.

---

## 2. Mappa di Migrazione: WebGL2 (GLSL) → WebGPU (TSL / WGSL)

| Aspetto | WebGL2 / GLSL | WebGPU / WGSL / TSL |
|---|---|---|
| **Init Renderer** | Sincrono (`new WebGLRenderer()`) | **Asincrono obbligatorio (`await renderer.init()`)** |
| **Clip-space Z (NDC)** | `[-1, +1]` | **`[0, +1]`** (attenzione a depth → world pos e depth compression!) |
| **Viewport / Scissor Y** | Bottom-up (Y=0 in basso) | **Top-down** in framebuffer/scissor WebGPU |
| **GPGPU Simulations** | 2 FBO ping-pong + fullscreen triangle + packing `vec4` | **Compute Shader (`@compute` / TSL `Fn().compute(N)`) + `StorageBuffer`** |
| **Uniforms** | Singoli `gl.uniform*` | **Uniform Buffers (UBO)** con **allineamento 16-byte** (`vec3` = 16 B in struct WGSL!) |
| **Attribute-less Draws** | `gl_VertexID` | `@builtin(vertex_index)` in WGSL / `vertexIndex` in TSL |
| **Blending selettivo su MRT** | Estensione `OES_draw_buffers_indexed` | **Nativo** per singolo color target nella `GPURenderPipeline` |
| **Atomic Voxel Splatting** | `THREE.Points` + `MaxEquation` | Compute Shader con `atomicAdd`/`atomicMax` su `StorageBuffer` + `Storage3DTexture` |
| **Shader Composition** | `#pragma glslify` + `ShaderChunk` string-patching | **TSL Node Graph** in TypeScript (type-checked, tree-shakable) o `.wgsl?raw` / TypeGPU |
| **GPU Timing** | `EXT_disjoint_timer_query_webgl2` | Feature `'timestamp-query'` + `resolveTimestampsAsync()` |
| **Device Lost** | `webglcontextlost` | `device.lost` / `renderer.onDeviceLost` |

---

## 3. Best Practice Three.js WebGPU + TSL & WGSL Pitfalls Critici

### Best Practice
1. **Import ufficiali**: `three/webgpu` per renderer/materiali nodali/`RenderPipeline`, `three/tsl` per il grafo nodi, `three/addons/tsl/display/*` per nodi display (`BloomNode`, `SMAANode`, `FXAANode`, ecc.).
2. **Materiali**: usare **esclusivamente `THREE.NodeMaterial`** custom in TSL (mai `MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshStandardNodeMaterial`, `MeshPhysicalNodeMaterial`, `ShaderMaterial` GLSL o `THREE.Light`: troppo pesanti in compilazione WGSL, registri e bandwidth). Usare `MaterialRegistry` + `stripMaterials: true` sui GLB.
3. **Uniform Reattivi Zero-Alloc**: creare tutti i `uniform(...)` una sola volta in `init()` e aggiornare `.value` in `update(dt)`.
4. **Batched Compute**: accodare i compute node con `backend.enqueueCompute(node)` per inviare un solo `renderer.compute(queue)` per frame.
5. **Fallback WebGL2**: `THREE.WebGPURenderer` fa fallback trasparente a WebGL2 (testabile con `?backend=webgl`); per esperienze che richiedono compute pesanti non emulabili, rilevare `!backend.isWebGPU` e attivare una modalità leggera o fallback dedicato.

### WGSL / TSL Pitfalls Critici (da rispettare sempre)
1. **Uniform Control Flow per Texture Sampling**: dentro qualsiasi `If(...)` non-uniforme, **mai** usare `texture(tex, uv)` implicito (fallisce validazione WGSL!). Usare sempre `.sample(uv).level(lod)` (`textureSampleLevel`) o `textureLoad`.
2. **Valutazione Eager di `select(cond, a, b)`**: in WGSL `select` valuta **entrambi** i rami prima di scegliere — proteggere sempre eventuali denominatori con `max(denom, 1e-5)` per evitare `NaN`/`Inf` che esplodono in bloom/TAA!
3. **Prevenire WGSL Code Bloat**: usare `.toVar()` su espressioni riutilizzate e **`.setLayout({ name, type, inputs })`** su helper TSL richiamati più volte affinché WGSL emetta funzioni chiamabili invece di inlinare esponenzialmente il grafo.
4. **Subresource Aliasing su `Storage3DTexture` / Mip Pyramids**: in WebGPU non puoi leggere mip `k-1` e scrivere mip `k` della stessa `StorageTexture` nello stesso dispatch; usare buffer companion o un **buffer flat `R32F`** (evita anche conflitti di mip-binding in `WGSLNodeBuilder`).
5. **`rg11b10ufloat` con Alpha Blending & Drift**: verificare `renderer.hasFeature('rg11b10ufloat-renderable')`; in ping-pong TAA applicare `ditherULPNode` per cancellare lo scurimento da troncamento HW verso zero.
6. **Precisione `sin`/`cos` WGSL per FFT/Simulazioni**: la spec WebGPU consente errore fino a `2⁻¹¹` su `sin`/`cos` nativi — per FFT spettrali o parità CPU-GPU, usare un polinomio Taylor `f32` custom (gradi 9/8).
7. **iOS Safari WebKit Crash (`deferDestroy`)**: `installDeferDestroy(device)` (già attivo in `ThreeWebGPUBackend.ts`) differisce `GPUTexture.destroy()` e `GPUBuffer.destroy()` a `device.queue.onSubmittedWorkDone()`.
8. **Evitare `snorm8` Render Attachments su Mobile**: preferire `unorm8` centrato a `128` (`val * 0.5 + 0.5`).
9. **MRT + `NodeMaterial.fragmentNode` vs `MeshBasicNodeMaterial.colorNode`**: in Three.js WebGPU, impostare `material.fragmentNode = vec4(...)` sovrascrive l'intera struct di output fragment e **scarta i target MRT (`normal`, `velocity`)** causando errori di validazione `Color target has no corresponding fragment stage output`. Per mesh di scena compatibili con `scenePass.setMRT(...)`, usare `MeshBasicNodeMaterial` (0 luci/PBR Three.js, leggerissimo) con `colorNode` + `positionNode`, oppure `outputStruct(...)` esplicito!
10. **`RG11B10UFloat` (`UnsignedInt101111Type`)**: richiede **`THREE.RGBFormat`** (non `RGBAFormat`, che fallisce la validazione `Unsupported texture type with RGBAFormat`).

---

## 4. Roadmap di Estensione Futura (TypeGPU / vgpu / WebGPU Nativo)

1. **TypeGPU (`typegpu`)**: struct, bind group layout, buffer tipizzati e compute/render shader in **TypeScript puro** con zero boilerplate WGSL. Si integra aggiungendo `src/engine/backends/typegpu/TypeGPUBackend.ts` che implementa `RenderBackend`.
2. **vgpu (`vgpu` + `@vgpu/wgsl`)**: esempio pronto in [`examples/vgpu/`](../../examples/vgpu/README.md), con WGSL modulare, tempi GPU e smoke test. Solo WebGPU, senza fallback WebGL2. Parti da lì, seguendo «Usarlo in un progetto».
3. **WebGPU Nativo (`@webgpu/types`)**: controllo totale su `GPURenderBundle`, `IndirectDraw` GPU-driven, `storageTexture` 3D e pipeline minimali da ~15 KB. Vite importa direttamente `.wgsl?raw` con HMR immediato.
4. **Core già pronto**: `Engine`, `Settings`, `Capabilities`, `Signal`, `TaskQueue`, `AssetManager`, `SecondOrderDynamics`, `BrownianMotion`, `Tween`, `InputManager`, `ScrollManager`, `DebugGui` e `StatsOverlay` restano invariati su qualsiasi backend.
