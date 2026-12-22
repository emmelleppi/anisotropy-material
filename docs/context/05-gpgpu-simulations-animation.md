# 05 — GPGPU, Compute Shaders, Simulazioni, Skinning & Animazione Procedurale

## 1. Architettura Compute WebGPU (vs Ping-Pong FBO)

In **WebGPU (`Fn(...).compute(count)` in TSL o `@compute` in WGSL)**:
- Lo stato vive in **`StorageBuffer` / `instancedArray`** tipizzati (`vec3`, `vec4`, `uvec2`, `uvec4`, struct) — nessun mapping 1D↔2D UV o texel-center `+0.5/size`.
- Aggiornamento **in-place** sullo stesso buffer per simulazioni indipendenti (particelle, FSM, deformazioni); doppio buffer (`read`/`write`) solo quando esiste dipendenza spaziale tra vicini (fluidi, hair constraint, boids, reazione-diffusione).
- Stesso `StorageBuffer` letto direttamente dal vertex shader con **zero texture fetch**.
- **Single Batched Compute Submit**: accodare tutti i compute node del frame tramite `backend.enqueueCompute(node)` così il renderer li invia in un singolo `renderer.compute(queue)` riducendo command-encoder e barrier overhead.

---

## 2. Packing Estremo dello Stato GPU & 1-Thread Ray-March Picking

- **−55% VRAM sui particle buffer** (es. `9.4 MB` per 262k particelle):
  - `positionLife`: `vec4<f32>` (16 B)
  - `prevPosition`: `uvec2` con **`packSnorm2x16(pos / bound)`** (8 B, precisione `~0.05 px` per TRAA/Hi-Z!)
  - `velocity`: `uvec2` con **`packHalf2x16`** (8 B)
  - **0 byte di static info buffer**: sintetizza random statici per-istanza in 3 ALU ops via **`pcgHash01Node(instanceIndex)`** (`tsl/commonNodes.ts`).
- **Constant-Area-Density Frustum Trapezoid CDF**: per campi di particelle/detriti su teleobiettivi radenti, applicare la CDF inversa dell'area del trapezio `w(v) = sqrt(w0² + v*(w1² - w0²))` per garantire densità uniforme di istanze/m² dal primo piano all'orizzonte su qualsiasi aspect ratio.
- **1-Thread Compute Ray-Marcher + 6-Step Binary Search (`compute(1)`)**: interseca il raggio del cursore direttamente contro un heightfield/superficie GPU dinamica (`< 0.0005` u precisione, `~0.001 ms`), eliminando l'errore di parallasse dei piani piatti `Z = 0`.

---

## 3. Lock-Free Atomic Spatial-Hash PBD Collision (100% GPU)

Per collisioni particella-particella fino a 262k istanze senza radix sort né prefix sum:
1. Griglia uniforme aderente al volume attivo (es. `96×96×32 × 8` desktop = `10.6 MB`, `64×64×24 × 6` mobile = `2.7 MB`).
2. `clearGrid`: azzera `cellCountBuffer`.
3. `buildGrid`: alloca slot lock-free con `slot = atomicAdd(cellCount[cellIdx], 1)`.
4. `solveCollision` (1–4 iterazioni Jacobi PBD): restringe il loop all'AABB stretto `pos ± maxRadius` (~8 celle visitate invece di 27!), usa guard `If(dist > 1e-5)` per evitare trig su collisioni normali, impacchetta il delta in `f16x3` (`uvec2`).
5. `applyCollision`: **zero-delta early-out** (`If(packed.x != 0 || packed.y != 0)`) salta le scritture DRAM su tutte le particelle non in collisione e trasferisce parte del delta in velocità.

---

## 4. Quaternion GPU Skinning, VAT & Deformazioni Procedurali

### 4.1 2-Bone Quaternion Skinning (7 float/osso invece di 16)
- Sostituisce `mat4` (16 float/osso) con `pos.xyz` + `quat.xyzw` (7 float/osso) letti da un `StorageBuffer` o texture float di animazione (esportabile da Blender/Houdini in glTF/binario):
  ```wgsl
  fn qrotate(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
  }
  ```
- **Multi-Clip Crowd VAT Atlas**: concatenare tutte le animazioni (idle/walk/run/fall/dead) in un unico buffer/texture; ogni istanza seleziona il range di frame dal proprio stato FSM + offset random → centinaia di migliaia di personaggi animati in **1 draw call**.
- **GPU-Skinned Depth Pass**: replicare la stessa trasformazione nel pass di profondità/ombra.
- **Progressive Bone-Twist Interpolation**: in skinning offline/CPU, interpolare progressivamente il twist lungo l'osso per eliminare l'effetto "candy-wrapper" su spalle e avambracci.

### 4.2 Deformazioni Procedurali & Fisica Leggera
- **CPU XPBD Tetrahedral Soft Body + GPU Barycentric Skinning**: solver XPBD (10 substep, edge constraints ogni substep, volume preservation ogni 3 substep, spatial hash 3D zero-alloc) → upload vertici tetraedri → un singolo compute shader applica lo skinning baricentrico a decine di migliaia di particelle!
  - Passo fisso, presa, lancio e tracce di contatto: [`xpbd-soft-body.md`](../techniques/xpbd-soft-body.md). Forme che cambiano topologia: [`surface-nets-tiles.md`](../techniques/surface-nets-tiles.md). Inerzia di un velo su una clip: [`film-and-inside-view.md`](../techniques/film-and-inside-view.md).
- **Verlet Wiggle Bone Chains**: 3 substep Verlet spring-damper con vincolo rigido di lunghezza osso + `BrownianMotion` + quaternion swing (`setFromUnitVectors`).
- **Vertex-Shader Head LookAt senza Skeleton**: `qrotate` attorno a `u_lookAtPivot` modulato da una banda sferica `smoothstep(rFrom, rTo, dist)`.
- **Rotor Blade Motion-Blur Stretching**: ruota selettivamente solo i vertici sul lato trailing (attributo `_side`) proporzionalmente a `u_spin`.
- **Quaternion Edge-Pivot Rolling**: `qrotate(spinOrient, pos - pivot) + pivot` + clip-plane spawn (`clipY < 0 -> discard`).
- **Pre-Fractured Centroid Shatter**: forza `life > 0.999 ? originalPos : pos` a riposo per garantire zero micro-fessure sulla mesh integra.

---

## 5. Fluidodinamica GPU, Hair, Erba & Sistemi Particellari

### 5.1 Fluidodinamica Multi-Scala Accoppiata (WebGPU Compute)
- **Global 2D NSWE (`256²` `Float32` storage buffer)**: schema volumi finiti 2° ordine MUSCL-minmod + ricostruzione idrostatica Audusse (2004) + HLL Riemann + SSPRK2 + wave-breaking detector Kennedy (2000) + readback async compatto ogni 2 frame (`getArrayBufferAsync`) per fisica CPU/audio.
- **Local Toroidal SWE (`256²` `RGBA16F`, `5 cm/cell`, 140 Hz)**: griglia MAC staggered + vorticity confinement + scia von Kármán (Strouhal) + **atomic `int32` dipole splat** per feedback da boids/oggetti + auto-sleep a riposo.
- **Spectral Kelvin Wake eWave FFT (`128²`, 3 pass SRAM)**: dispersione gravità-capillarità con integrazione esponenziale esatta (stabile a qualsiasi fps) + **Taylor `sincos` f32 custom** (la spec WGSL consente errore `2⁻¹¹` su `sin/cos` nativi!).
- **MacCormack Foam + Regularized Lagrangian Flow-UV**: 2° ordine MacCormack con 4-texel min/max clamp + **blue-noise stochastic rounding** (`floor(v*255 + bn)/255`) anti-stagnazione su `RGBA8`, e `RGBA16F` per concentrazioni basse anti-drift FPS.

### 5.2 ScreenPaint Trail, 2D FLIP & Reazione-Diffusione
- **ScreenPaint Curl-Advected Trail**: buffer `1/4` res + velocità sfocata `1/16` res, capsule `sdSegment(uv, prev, curr)`, advection con gradiente analitico 2D (`noised`), e decadimento minimo `>= 0.004` (`> 1/255`) anti-ghosting su `RGBA8`.
- **CPU 2D PIC/FLIP Fluid**: griglia MAC staggered + spatial hash + collider AABB estratti dai DOM rect.
- **2D Gray-Scott Reaction-Diffusion**: `256²` ping-pong, 3 iterazioni/frame con noise scrolling su `feed`/`killRate`.

### 5.3 Particelle, Hair, Boids & GPU-Driven Grass
- **GPGPU Hair Chain Solver in 1 Compute Shader**: a differenza di WebGL2 (che richiedeva N pass ping-pong per segmento), in WebGPU **1 thread per ciocca** risolve l'intera catena radice→punta in registri locali (stiffness `falloff²`, gravità, inerzia radice, lunghezza segmento, floor clamp `sqrt(L² - prevY²)`).
- **GPU-Driven Screen-Space Grass**: reticoli nidificati → CPU frustum-XZ crop + sweep front-to-back → 3 compute (`reset`, `cull`, `clamp`) → `atomicAdd` in buffer **`uvec4` bit-packed (16 B/filo)** → **`drawIndexedIndirect`** + vertex-lit 9-vertex strip che fa morph in ciuffo da 3 fili a distanza + **Pixar (2007) stochastic aggregate LOD** + arco circolare length-preserving.
- **Ring-Buffer GPU Particles (`atomicAdd` slot)** + **GPU Boids** con doppi buffer deterministici, splat atomico sul fluido e async readback verso la CPU.
- **262k Crowd AI + 2D Flowfield**: FSM continua in `state.w` + scia 2D con decadimento `-1/255` il cui gradiente spaziale fornisce vettori di fuga in O(1).
- **Braided Spline Tubes & 4-Layer Linked Trails**: 24 tracce elicoidali in buffer `256×24` estruse in **1 instanced draw call** (sezione triangolare, frame Frenet via differenze finite), oppure particelle multi-layer che inseguono il layer padre.

---

## 6. 3D Gaussian Splatting & Optical-Flow Interpolation

- **3D Gaussian Splatting**: geometry attribute-less (solo index buffer, `splatID = vertexIndex / 4`, `cornerID = vertexIndex % 4`), covarianza 3D→2D via Jacobiana `J` + low-pass `0.3`, autovettori 2×2, SH 0–3, frustum cull in vertex shader + radix sort 24-bit in Web Worker WASM (o GPU radix sort in Compute Shader WebGPU) con dirty-check camera (`dot < 0.99999 || |Δz| > 1e-5`) e `setDrawRange(0, validCount * 6)`.
- **Optical-Flow Frame Interpolation**: warpa sequenze a basso FPS tramite motion vector bidirezionali con test di consistenza per disocclusioni + Pull-Push Mip Dilation a 8 livelli per riempire i buchi.
