# 04 — Lighting, Materiali, Shader Tricks & Global Illumination

## 1. Illuminazione & IBL ad Alte Prestazioni

### 1.1 L2 Spherical Harmonics in Uniform + Equirectangular Mip Atlas
- **Diffuse Sky Irradiance a 0 Texture Fetch**: pre-analizzare l'HDRI (clampando via il sole per non raddoppiarlo col GGX analitico) in **9 coefficienti L2 Spherical Harmonics** passati come uniform — valutabile anche nel **vertex shader**!
- **Split-Sum Specular IBL senza PMREM runtime**: texture equirettangolare RGBM/HDR con 6 livelli mip impilati verticalmente (`uv /= pow(2, level); uv.y += 1 - exp(-LN2 * level)`) + `brdf.png` LUT, interpolando tra `floor(lod)` e `ceil(lod)` via roughness.

### 1.2 Zero-Texture Analytical Studio Softbox IBL
Per look puliti da studio senza alcuna cubemap/HDRI: valutare analiticamente lungo il vettore riflesso `R` 3 pannelli softbox filtrati per roughness (overhead key + side rim strip + opposite fill + under-bounce) modulati da AO.

### 1.3 Dynamic Real-Time Cylindrical-LED / Feedback IBL
- **LED Wall IBL**: bake una tantum via `CubeCamera` in una texture che codifica `(UV LED, LOD, shading)` anziché RGB; ogni frame ricompone `iblSpecRT` dalla texture LED live e aggiorna `iblDiffuseRT` con **integrazione Monte Carlo emisferica temporale** (8 campioni jitterati/frame fusi al `0.1`); in shading usa intersezione analitica raggio-cilindro + `textureLodBicubic`.
- **Micro-IBL a 1/16 res**: catturare il background animato in un RT `width >> 4` e campionarlo come riflessione live sugli oggetti hero a costo quasi zero.
- **One-Time Top-Down Ground Color Bounce**: renderizzare il terreno una volta dall'alto (`256²`) per simulare rimbalzo cromatico sui personaggi modulato da `smoothstep(1, -1, worldNormal.y)`.

---

## 2. Architetture Shadowless, AO & Area Lights Esatte

### 2.1 Area Light Testurizzata Esatta (LTC) + EON 2025 + Ombre Cromatiche Zero-Shadow-Map
- **Exact Sutherland-Hodgman Horizon-Clipped LTC**: al posto dell'approssimazione sphere-clipped (3–22% errore su emitter grandi), usa fast-path se tutti i 4 corner hanno `z > 0`, altrimenti clippa esattamente il poligono a `z = 0`, somma i fit razionali Hill & Heitz (2016), applica **multi-scattering Fresnel energy compensation** e campiona un singolo atlas prefiltrato `1.5×W` (aggiornato solo su `requestVideoFrameCallback`).
- **Analytic EON Diffuse (Portsmouth, Kutz, Hill 2025)**: Oren-Nayar energeticamente conservativo lungo la direzione dominante del form-factor, con single+multi-scattering albedo analitico.
- **Ombre Cromatiche Live & GI Multi-Bounce in 1 Draw Call**:
  - 32 visibilità tile (4-bit `sqrt`) + 8 coefficienti radiosity block (8-bit `sqrt`) baked negli attributi vertex, ripesati ogni frame nel vertex shader con la radianza RGB live di ogni tile (**Heitz/Hill/McGuire 2018 ratio estimator**):
    $$\text{shadow}_{\text{RGB}} = \text{mix}\!\left(1,\; \frac{\sum (L_i + \epsilon)(f_i + \epsilon) V_i}{\sum (L_i + \epsilon)(f_i + \epsilon)},\; k\right)$$
  - Produce ombre morbide **colorate** e GI dinamico da video con **0 shadow map e 0 shadow pass**.

### 2.2 Shadowless Outdoor / Scene Dinamiche
| Tecnica | Come funziona |
|---|---|
| **Static Heightfield Surface + Volume Horizon Maps** | Raymarch 96 step una tantum (1 ms) in `surfaceRT` (`1024² RGBA8`: shadow + 3 noise in 1 fetch!) + `volumeRT` (`512² RG16F`: altezza orizzonte `hs` + penombra) per ombreggiare oggetti dinamici con 1 confronto di altezza |
| **Dynamic Articulated SDF Compute Shadow Map** | Marcia un SDF articolato (ellissoidi + capsule + ali con `smin`) in compute `128²` dentro un `vec4` storage buffer (dual record globale + contatto, texel-snapped con isteresi) → <1 ms anche su iPhone |
| **Half-Res Screen-Space Contact Shadows + `sunShare`** | 8 step view-space verso il sole (blue-noise/IGN jitter) con `sunShare = sun / (sun + skySH)` per non scurire doppiamente aree già in ombra + `Discard` dove `s > 0.997` |
| **Analytical Capsule AO, Soft Shadows & Bounce GI** | Trasforma il punto nello spazio locale dei vicini via `conj(quat)` e valuta 3 capsule ortogonali per AO (`o.x*o.y*o.z`), penombra, riflessione raggio-cilindro e GI bounce `(1 - ao²)*nearColor` |
| **Analytical SDF CSG Soft Shadows** | Modella la geometria esatta con `sdCappedCone` CSG in shader e raymarcha 16–32 step per ombre perfette senza shadow map |
| **7×7 Float Grid + GPU 4-Tap Bicubic Contact AO & Fake GI** | Impacchetta una griglia logica in una minuscola texture float ogni frame e la campiona con filtro bicubico 4-tap (`textureBicubic`) per contact AO morbidissimo e color bleeding |
| **6-Axis Directional Baked AO (`_aon`/`_aop`)** | Blenda 6 valori di AO pre-baked lungo `±X/±Y/±Z` in base a `sign(normal)` e `abs(normal)` |
| **Animated Light-Space Gobo Projection** | Riusa la shadow/light matrix con drift sinusoidale lento per proiettare ombre di foglie/caustiche su tutta la scena |

---

## 3. Global Illumination 2D & 3D in Real-Time

### 3.1 2D GI: Jump Flooding SDF + Sphere Tracing + 16-Frame Ring Buffer
1. **Seed Pass**: scrive `(uv.x, uv.y, 1, alpha)` su occluder/emitter.
2. **Jump Flooding Algorithm (JFA)**: `ceil(log2(max(W,H)))` pass ping-pong in spazio aspect-corrected per costruire l'SDF Voronoi esatto *(se gli ostacoli sono statici gira una sola volta al load!)*.
3. **Sphere-Traced Raymarch**: `8–12` raggi stratificati jitterati per pixel, avanzando di `max(minStep, dist)` fino a 24–28 step con Beer-Lambert `exp(-d * falloff)`.
4. **16-Frame Exact Temporal Ring Buffer**: scrive in 1 canale di 1 di 4 target RGBA (o 16 slice di `texture_2d_array` in WebGPU) e media i 16 frame → **192 raggi/pixel effettivi, zero ghosting esponenziale, solo 4 fetch**.

### 3.2 3D Volumetric Light Field (`Storage3DTexture` Atomico)
Evoluzione WebGPU dei 2D sliced atlas:
- **`Storage3DTexture(64, 64, 32)` `RGBA16F`** (aggiornata anche a half-rate ogni 2 frame):
  1. **Single-Voxel Atomic Splatting** (8× meno `atomicAdd` rispetto al trilineare 2×2×2) in 4 buffer atomici `u32` fixed-point (`density`, `eR`, `eG`, `eB`).
  2. **Resolve + Clear fuso**: divide per scala, azzera subito l'atomico con `atomicStore(..., 0)` (elimina il pass di clear!) e scrive mip 0.
  3. **Piramide 4-Mip su Buffer Companion**: evita conflitti subresource aliasing WebGPU (non legge e scrive la stessa `Storage3DTexture` nello stesso dispatch).
  4. **Gradienti Tetraedrici Isotropi a 4 Tap**: `−33%` texture fetch rispetto ai 6 tap centrali per estrarre la direzione del GI bounce!
  5. **16-Byte Cache-Line Lighting (`uvec4`)**: impacchetta `packUnorm4x8(shadow, ao, density, giDirW)`, `packHalf2x16(giR, giG)`, `packHalf2x16(giB, state)`, `packSnorm2x16(octEncode(giDir))` → **1 sola lettura casuale per pixel** (`−67%` VRAM).

---

## 4. Volumetria, Materiali Procedurali & Acqua Fisica

- **Equi-Angular Volumetric Ray-March (Kulla & Fajardo 2012) + 4-Tap Joint Bilateral Depth Upsample**: concentra i campioni vicino alla sorgente con `ignNode` + Henyey-Greenstein + 32³ 3D haze noise a metà risoluzione, upscalato preservando i bordi di profondità senza aloni.
- **Analytical Closed-Form Volumetric Beam Scattering**: punto più vicino tra raggio camera e segmento luminoso + integrale analitico `atan()` — zero raymarching!
- **Liquidi torbidi, ombra colorata e caustiche nello spazio della luce**: [`volume-optics.md`](../techniques/volume-optics.md). **Camera dentro un volume**: [`film-and-inside-view.md`](../techniques/film-and-inside-view.md).
- **Analytical Exponential Height Fog (Inigo Quilez)**: disponibile in `tsl/commonNodes.ts` (`iqHeightFogNode`).
- **Volumetric Clouds**: ray-sphere analytic union, `32³` periodic Worley+value 3D noise, Beer-Lambert + Schneider powder term + dual-lobe HG (`+0.55 / -0.25`) + Hillaire energy-conserving integration + CPU frustum-sphere culling.
- **Volumetric Smoke da 2D Flipbook**: 8 step raymarch in un AABB mappando `1 - pos.y` su 30 frame di storia di un flipbook 12×10 (`textureBicubic`).
- **Fourier Harmonic Looping Animation**: componente DC + armoniche 1–5 impacchettate in texture statiche per fumo/gobo in loop perfetto senza video.
- **Zero-Tiling Procedural Surfaces**:
  - **64³ `RGBA8` `Data3DTexture` Analytic-Gradient Grain**: 4 matrici 3D ortonormali ruotate con rapporti irrazionali ($\phi$, $\sqrt{3}$) + domain warp → 0 `sin()` per pixel, zero tiling.
  - **Mikkelsen (2022) Hex-Tiling con Distance + DOF-CoC LOD**: alza l'esponente baricentrico `4 → 20` dove lontano o sfocato dal bokeh collassando 3 tap in 1 tap!
  - **Multi-LOD Quartz Sand Glints** (slope-space facet matching, skippato in ombra).
- **Acqua Fisica & Schiuma**:
  - **Lifted-Mesh Exact Segment Intersection**: alza i vertici near-shore fino a `+8 cm` e risolve l'intersezione esatta con 2 step secante/bisezione → shoreline pulite fino a 1° di incidenza radente.
  - **Toksvig/LEAN + Cox-Munk Roughness** + **1-Step Secant Snell Refraction** (impedisce a rocce/gambe poco profonde di ereditare offset profondi) + **Two-Layer Closed-Form In-Scattering** + **Evan Wallace Refracted-Mesh Caustics** (`area0/area1` con dispersione cromatica RGB).
  - **Variance-Preserving Dual-Phase Foam Blending**: `wn = invSqrt(wA² + wB² + 2ρ wA wB)`.
- **Altri Shader Tricks**:
  - **Depth-Map Raymarched 3D Parallax + Vogel-Disk Bokeh** su card/ritratti.
  - **3-Stage Analytical PBR + Beer-Lambert Chord SSS** (`chord = sqrt(1 - d²)`) e **Liquid Plastic PBR su Round-Cone SDF** (`R16F`, `MaxEquation` CSG union + pillow-dome normal + dual GGX clearcoat).
  - **Spectral Thin-Film Interference LUT** (64 bande 380–780 nm CIE 1931), **Crease-Angle Union-Find + 16-bit ID CAD Outline G-Buffer**, **Blue-Noise Distance Dither Transparency** (near-camera fade senza sorting), **GPU Bicubic B-Spline Filtering (4 tap)**, **In-World 3D MSDF Typography** (`median(r,g,b) - 0.5` + `fwidth`).
