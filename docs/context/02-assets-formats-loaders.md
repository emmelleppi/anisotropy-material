# 02 — Asset Pipeline, glTF/GLB, Compressione & Loaders

## 1. Pipeline Standard: glTF / GLB + Attributi Custom

**glTF 2.0 / GLB** è il formato primario per geometrie, gerarchie di scena, camere, animazioni e point cloud, arricchito con **attributi vertex custom** e `extras` esportati da Blender o Houdini.

### 1.1 Attributi Vertex Custom in glTF 2.0
Per specifica glTF 2.0, ogni attributo custom deve iniziare con `_` (es. `_AO`, `_PART`, `_CURVEU`, `_BONE_IDS`, `_AON`, `_AOP`, `_TET`, `_BARY`):
- `GLTFLoader` carica automaticamente tutti gli attributi `_CUSTOM` in `geometry.attributes` convertendo il nome in **lowercase** (es. `_PART` → `_part`, `_AO` → `_ao`).
- Usare `GltfAssetLoader.getCustomAttribute(geometry, '_PART')` e `GltfAssetLoader.inspectCustomAttributes(scene)` per ispezionare e leggere gli attributi in modo sicuro.
- **Usi ad alto impatto degli attributi custom in GLB**:
  - **Multi-material batching in 1 draw call**: `_part` (ID materiale/zona) + `_ao` per gestire 4–10 materiali PBR distinti in un singolo mesh.
  - **Baked directional AO**: `_aon` (`-X/-Y/-Z`) e `_aop` (`+X/+Y/+Z`) per AO direzionale real-time senza shadow map.
  - **Placement / Instancing point clouds**: esportare punti/null da Blender/Houdini in un GLB leggerissimo (`position`, `_orient`, `_scale`, `_curveu`) e convertirli in `InstancedMesh` / `StorageBuffer`.
  - **Metadati nodo (`userData` / `extras`)**: custom properties di Blender/Houdini arrivano direttamente in `object.userData` (es. parametri animazione, layer, flag `skipReflection`, target focus DoF).

### 1.2 Compressione Geometria & Texture (`@gltf-transform` + `toktx`)
- **Geometria — Meshopt (Preferito) vs Draco**:
  - **`EXT_meshopt_compression` + `reorder({ target: 'performance' })`** (`MeshoptDecoder` integrato in `GltfAssetLoader.ts` con zero fetch WASM extra): decompressione **5–10× più veloce** di Draco, preserva l'ordine e la precisione degli attributi custom, ottimo per scene con molti asset e startup rapido.
  - **`KHR_draco_mesh_compression` (`EDGEBREAKER`)**: utile su mesh organiche ad altissima densità quando la dimensione in byte è il vincolo assoluto (attenzione: Draco riordina i vertici e quantizza gli attributi).
  - **Quantizzazione `KHR_mesh_quantization`**: posizioni in `Int16`/`Uint16` e normali in `Int8`/`Octahedral 16-bit`, dequantizzate gratis dal transform node o dallo shader.
- **Texture — KTX2 / BasisU (`toktx`)**:
  - Diffuse / Data / Info: **ETC1S** (`toktx --bcmp`) con `--input_swizzle` per channel packing.
  - Normal map / Roughness-AO critiche: **UASTC** (`--uastc 3 --uastc_rdo_l 50 --zcmp 19`) per evitare artefatti a blocchi.
  - **Vantaggio chiave KTX2**: la texture resta **compressa direttamente in VRAM** (BC7 / ASTC / ETC2), riducendo memoria GPU e bandwidth del 75–85% rispetto a PNG/WebP!
- **Memory Audit CLI**: eseguire `gltf-transform inspect` sui `.glb` in CI/build per controllare triangoli, draw call e peso VRAM prima del rilascio.

### 1.3 Pass di Ottimizzazione GLB Material-Stripped + KTX2 + `materials.json`
Invece di inventare un formato binario proprietario per ogni mesh, il pattern ottimale è **GLB geometry-only/material-stripped + texture KTX2 esterne + `materials.json`**:
1. **Geometria**: `.glb` ottimizzato da `forge-cli` (`meshopt` + `quantize` + `_PACK0`/`_PACK1` + LOD + `extras.assetManifest`), **senza materiali PBR Three.js**.
2. **Texture per tier**: estratte, ridimensionate (`desktop` max 1024/2048, `mobile` max 512/1024), channel-packed (`ORM`, `RG` normal) e compresse in KTX2 (`UASTC` normali, `ETC1S` albedo/maschere → **−75% VRAM**).
3. **Assegnazione materiali a runtime (`MaterialRegistry` + `GltfAssetLoader`)**:
   - `GltfAssetLoader` ha **`stripMaterials: true` di default**: elimina e fa `.dispose()` immediato di qualunque `MeshStandardMaterial` nel GLB, estrae i metadati scalari (`colorHex`, `roughness`, `metalness`, `emissiveHex`) e risolve il materiale tramite `backend.materials` (`MaterialRegistry` + `materials.json`) in un **`THREE.NodeMaterial` custom leggero** (o pipeline WGSL su TypeGPU/WebGPU nativo).
   - *Quando usare un binario custom multi-stream `meshopt`*: solo su mega-scene statiche single-draw-call (500k+ triangoli con decine di canali di luce/ombra per vertice).

---

## 2. Strategie Texture & GPU Channel Packing

### 2.1 Riduzione VRAM tramite formati a canale minimo & Array Textures
- Mappe 1 canale (AO, height, alpha, mask): usare formato `R8` (`RedFormat`) invece di `RGBA8` (**−75% VRAM**).
- Normal map 2 canali (RG): usare `RG8` (`RGFormat`) o `BC5` / `EAC RG11` e ricostruire `z = sqrt(max(0.0, 1.0 - x*x - y*y))` in shader (**−50% VRAM**).
- **Luma-only Albedo Compression**: per superfici naturali/monocromatiche (sabbia, roccia, intonaco), salvare solo `s = sqrt((Y * AO - lo) / (hi - lo))` in 1 canale KTX2 e ricostruire albedo tintata + maschera height-blend in shader.
- **`CompressedArrayTexture` / `DataArrayTexture`**: impacchettare 2–5 materiali affini in una sola texture array per rispettare il limite WebGPU di **16 texture per stage**.
- **Canali accorpati e mip nativi**: byte su GPU e download, ASTC e ripiego WebP in [`packed-surface-textures.md`](../techniques/packed-surface-textures.md).

### 2.2 Separate RGB + Alpha WebP Merging su GPU
Quando si usano WebP (non KTX2), WebP lossy con alpha spesso pesa più di due file separati (o 3 maschere alpha impacchettate in R, G, B di un'unica texture):
1. Scarica `albedo.webp` (RGB) + `alpha.webp` (o un canale di un atlas alpha).
2. Un singolo pass GPU li fonde in una texture RGBA con mipmap + max anisotropy.
3. **`.dispose()` immediato** delle sorgenti per azzerare duplicati in VRAM.

### 2.3 HDR Compatto con RGBM WebP
Invece di scaricare `.exr`/`.hdr` da diversi MB, codificare l'HDR offline in **RGBM** (`maxRange = 6` o `20`) in PNG/WebP, decodificarlo una sola volta su GPU (`rgb * (m * maxRange)`) in una `HalfFloat` texture e fare `.dispose()` della sorgente.

### 2.4 JS Heap Reclamation & Asset Tiering
- **`releaseAfterUpload(texture)`** (`src/engine/backends/three-webgpu/deferDestroy.ts`): su iOS Safari il limite di RAM tab è stretto — azzerare `texture.image.data = null` dentro `texture.onUpdate` subito dopo l'upload su GPU libera decine di MB di heap JS!
- **Tiering Mobile & AVIF**: servire varianti `_mobile` / `_ld` per geometrie e texture ad alta risoluzione; usare `capabilities.supportsAvif` per scegliere `.avif` con fallback `.webp`.
- **Atlas Clamping Anti-Bleeding**: per sprite/photo atlas, clampare sempre le UV interne di `0.5` texel (`clamp(uv * tileSize, 0.5, tileSize - 0.5) / atlasSize`) per evitare seam bilineari tra tile.

---

## 3. Formati Specializzati ad Alte Prestazioni

### 3.1 `.sog` (Spatially Ordered Gaussians — 3D Gaussian Splatting)
- Parser ZIP STORE (`method === 0`) zero-dipendenze + `createImageBitmap(..., { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })`.
- Repacking su GPU (**1 Compute Shader in WebGPU**) in `RGBA32UI` (128 bit/splat: `meansL`, `meansU`, `quats.xyz + alpha`, `pack101010(scales) << 2 | qmode`) + `RGBA8` (11-11-10 bit SH0 codebook), con dispose immediato delle sorgenti WebP.
- Decodifica logaritmica centri: `unlog(x) = sign(x) * (exp(|x|) - 1)`.

### 3.2 Multi-Stream `meshopt` Binary & Compressioni Specialistiche
Quando un dataset supera i limiti pratici del glTF standard (es. 500k–850k triangoli con attributi di visibilità/GI baked):
- **Multi-stream `meshopt`**: stream separati compressi con `MeshoptEncoder` (es. posizioni `u16` normalizzate nell'AABB + **normali ottaedriche 16-bit** nella `.w`, attributi `sqrt`-encoded, indici riordinati per vertex-cache).
- **Planar Byte-Split FP16 LUT**: separare low-byte e high-byte per canale su LUT float16 embedded (es. LTC 64×64) fa comprimere gzip/brotli fino a **~12× meglio**.
- **JPEG-LS LOCO-I MED + `deflate-raw`**: per heightmap/maschere `1025²`, il predittore `med(a,b,c)` su byte-plane + `DecompressionStream('deflate-raw')` nativo del browser riduce il peso del 50–60% senza dipendenze esterne.
- **Zero-Asset Procedural / Worker Baking**: generare texture 3D periodiche (`64³` noise analitico, `128×128×64` Phillips FFT, PSF Fraunhofer) in un Web Worker al boot (con fallback timeout `1500 ms`), e sostituire buffer statici di random con **PCG32 ALU hash** in shader.
- **Offline Mesh Optimization**: RTIN Martini multi-canale per terreni (zero T-junction), taglio poligoni lungo muri (`cutAlong`) anti-light-leak e conservative hidden-face culling.

---

## 4. Preloading a Fasi con `AssetManager` (Promise + `AbortSignal`)

`src/engine/assets/AssetManager.ts` gestisce coda pesata, concurrency controllata (`default = 6`), caching e cancellazione pulita via `AbortSignal`:

1. **Pool 1 — Critical Boot**: font base, preloader visual, blue noise / LUT minime.
2. **Pool 2 — Active Scene**: GLB + KTX2/WebP della prima scena pesati per dimensione in KB.
3. **Pool 3 — Deferred / On-Demand**: scene successive, splat pesanti, asset XR o dettagli caricati su interazione.
4. **Progressive DOM Image Promotion**: `1s` dopo `start()`, promuovere le `<img loading="lazy">` a `'eager'` **una per frame** per evitare picchi di decode sul main thread.
5. **Cancellazione**: ogni `load(signal)` riceve un segnale, da passare a `fetch`. `engine.dispose()` interrompe i download in corso e `boot()` restituisce `false`. `loadAll()` annullato **rigetta** con `AbortError`: un caricamento parziale non passa mai per completo.
6. **Rilascio**: `AssetManager.dispose()` chiude gli `ImageBitmap` e chiama `dispose()` sui valori che lo espongono, come i GLB. Non rilasciarli due volte a mano nella scena.
7. **Link Hover Prefetching**: per siti multi-pagina, prefetchare l'HTML/asset target su `mouseenter`.
