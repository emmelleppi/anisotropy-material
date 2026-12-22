# 09 — Forge Asset & Baking Pipeline (`forge`)

> **Percorso locale:** `/Users/marcoludovicoperego/Documents/personal projects/forge`  
> - **Modalità CLI Headless WebGPU (preferita per agenti AI):** `pnpm bake -- ...` (wrapper di `forge/scripts/forge-cli.mjs`, zero dipendenze extra, usa Chrome headless su Metal + Vite effimero).  
> - **Modalità UI Visuale (ispezione/look-dev):** `npm run dev` dentro `forge` → `http://localhost:5175`.  
> **Ruolo nella pipeline:** generare terreni, cuocere (bake) dati per-vertice/texture su WebGPU, ottimizzare mesh e costruire asset speciali (SDF, Impostor, Soft-Body Tetrahedra) esportando **GLB + `extras.assetManifest`** pronti per il template.

---

## 0. Uso Diretto via Agente (`pnpm bake` — Headless WebGPU CLI)

Dopo aver generato un modello raw (es. con Baku in `assets/raw/hero.glb`), l'agente può eseguire bake, compressione `meshopt`, quantizzazione, packing `_pack0`/`_pack1` e generazione `extras.assetManifest` **direttamente da terminale senza aprire la UI**:

```bash
# Elenca tutti i preset CLI, template e preset terreno disponibili
pnpm bake:presets

# Hero asset bake (WebGPU packed <= 7 vertex buffer: _PACK0=(daoP,ao), _PACK1=(daoN,thickness))
pnpm bake -- \
  --in assets/raw/hero.glb \
  --preset hero-bake \
  --name hero \
  --set bake-shadow.rays=256 \
  --out public/models \
  --json

# Mesh game-ready con LOD meshoptimizer + _AO
pnpm bake -- --in assets/raw/prop.glb --preset game-ready --name prop --out public/models --json

# SDF volume / Impostor relightable / Soft-body tetrahedra
pnpm bake -- --in assets/raw/hero.glb --preset sdf --name hero --out public/models --json
pnpm bake -- --in assets/raw/tree.glb --preset impostor --name tree --out public/models --json
pnpm bake -- --in assets/raw/blob.glb --preset soft-body --name blob --out public/models --json

# Terreno procedurale (nessun --in richiesto; usa --zip per archivio unico)
pnpm bake -- --preset terrain --terrain-preset dunes --name dunes --out public/models --json

# Grafo custom esportato da Forge + override JSON
pnpm bake -- --in assets/raw/hero.glb --graph forge-graph.json --params overrides.json --out public/models --json
```

### Contratto `--json` su `stdout`
Con `--json`, progress e log vanno su `stderr` e `stdout` stampa **un solo oggetto JSON**:
`{ ok, elapsedMs, backend, preset, outDir, files: [{ name, path, size }], manifest, stats, warnings }`.
- L'agente legge direttamente `manifest` e `files` dall'output CLI senza passi manuali.
- Per abilitare nodi in bypass (es. `lod` dentro `hero-bake` o `remove-hidden-faces` dentro `game-ready`), passare `--set lod.bypass=false` oppure usare `--graph`.
- Su un'altra macchina, configurare `FORGE_CLI_PATH=/path/to/forge/scripts/forge-cli.mjs` (o `FORGE_CHROME` per un Chrome custom).

---

## 1. Cosa Fa Forge (Mappa dei Nodi Chiave)

### Sorgenti & Geometria
- **`Load file`**: importa `glb` / `gltf` / `ply` / `obj` / `zip` (mantiene i file in IndexedDB locale).
- **`Terrain`**: generatore completo di terreni (rilievi procedurali, erosione fluviale / idraulica GPU / termica, profili costieri e beach/bar/rip/dune/scogliere, mesh TIN adattivo o griglia, `base` solida, `heightmap`, `bedrock`, `normal`, `sedimentDepth` e **17 layer/maschere**).
- **`Transform` / `Normals` / `UV project` / `Combine` / `Select meshes` / `Merge meshes`**: operazioni topologiche pulite (incluso `Combine` per cuocere un prop *contro* un terreno!).
- **`Densify`**: suddivisione adattiva degli edge **solo dove cambia il gradiente del bake** (precisione di ombre/AO per-vertice senza esplodere i triangoli nelle aree uniformi).
- **`Remove hidden faces`**: pass WebGPU RGB24 triangle-ID da N camere per eliminare fisicamente i triangoli mai visibili.
- **`Levels of detail`**: LOD tramite `meshoptimizer` che **preservano esattamente ogni attributo baked** su tutti i livelli.

### Bakes GPU (WebGPU Compute Worker, off main thread)
- **`Self shadow (6 axes)`**: produce **`daoP`** (`+X, +Y, +Z`) e **`daoN`** (`-X, -Y, -Z`) — self-shadowing morbido direzionale in tempo reale da qualsiasi luce dinamica senza shadow map!
- **`Ambient occlusion (+ bent normal)`**: produce **`ao`** e opzionale bent normal.
- **`Thickness` & `Directional thickness`**: produce **`thickness`** o **`dthP` / `dthN`** (6 assi) per SSS/traslucenza a costo zero in shader.
- **`Attribute math` / `Edit attributes` / `Compare attributes` / `Find shadow settings`**: algebra per-vertice (`mix`, `pow`, `remap`, `1-A`, ecc.), pulizia/rinomina, confronto RMSE/A|B wipe.

### Materiali & Texture
- **`Layered material` + `Material bake`**: materiale PBR a 6 layer height-aware (hex-tiling, triplanar) per terreni o qualsiasi mesh UV-mapped + bake GPU di `albedo`, `normal`, `ORM` con seam dilation.
- **`Set material`**: assegna mappe PBR (`map`, `normalMap`, `roughnessMap`, `metalnessMap`, `aoMap`) renderizzate in viewport e **embeddate nel GLB**.
- **`Attribute ↔ texture` / `Channel pack` / `Adjust texture` / `Normal from height` / `Blend textures`**: converte attributi vertex in texture (con edge padding) o viceversa, impacchetta 4 canali in 1 texture, esporta PNG 8/16-bit, `r16`, `f32` + sidecar JSON con range metrici.

### Asset GPU Speciali
- **`SDF volume`**: compute WGSL off-thread (es. `128×128×64` = 1.05M voxel in ~200 ms) → atlante 3D a slice Z (1-ch o RGBA 4-ch) + JSON bounds/voxel + snippet di decode.
- **`Impostor`**: cattura WebGPU 4-MRT (`HalfFloat`) **octahedral / hemi-octahedral** (`lit` o `relightable` con 6-axis self shadow + depth + parallax 3-view) → crowd di migliaia di istanze in 1 draw call.
- **`Tetrahedra`**: tetrahedralizer di Müller per soft-body XPBD + GPU barycentric skinning con normali da deformation-gradient.

### Produttività & Export
- **`Export model`**: esporta **GLB** (o PLY) con `meshopt` + quantizzazione (`positionBits`, `normalBits`, `uvBits`), **packing attributi in `vec4`**, LOD (file unico o separati), PBR embeddati e **`extras.assetManifest`** (+ `extras.terraforma` per terreni).
- **`Export all outputs`** (ZIP unico di tutti i sink) · **`Batch`** (applica lo stesso grafo a N file) · **`My pipelines`** (salva e riutilizza i tuoi grafi personali in `New…`).

---

## 2. Contratto Dati: `extras.assetManifest` v1 & Attributi GLB

Quando Forge esporta un `.glb`, scrive il manifest direttamente in `node.extras.assetManifest` (che `GLTFLoader` mette in `object.userData.assetManifest`).

### Regola Nomi Attributi glTF → Three.js
- Nel file `.glb`: sempre prefisso `_` maiuscolo (`_AO`, `_DAOP`, `_DAON`, `_THICKNESS`, `_SN`, `_PACK0`).
- In Three.js (`GLTFLoader`): automaticamente convertito in **lowercase** (`_ao`, `_daop`, `_daon`, `_thickness`, `_sn`, `_pack0`).
- **Lettura nel template**: `GltfAssetLoader.readAssetManifest(gltf.scene)`, poi `findManifestMesh(manifest, mesh)` e `manifestLayerNode(layers, 'daoP', 3)` (§ 3.1). `getCustomAttribute(geometry, '_DAOP')` restituisce i valori grezzi, senza range.

### Schema `AssetManifest` v1
```ts
interface AssetManifest {
  kind: 'asset-manifest';
  version: 1;
  generator: string;
  units?: string; // es. 'metres'
  up?: '+Y';
  bounds?: { min: number[]; max: number[] };
  sun?: { direction: [number, number, number] };
  meshes: Array<{
    node: string;
    vertices?: number;
    triangles?: number;
    layers: Array<{
      name: string;                    // es. 'ao', 'daoP', 'daoN', 'thickness'
      kind: 'analysis' | 'mask' | 'bake' | 'geometry' | 'other';
      components: 1 | 2 | 3 | 4;
      range: { min: number[]; max: number[] };
      vertexAttribute: {
        semantic: string;              // es. '_PACK0'
        threeName: string;             // es. '_pack0'
        type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
        component: number;             // offset canale dentro il vec4 impacchettato
        componentType: 'FLOAT' | 'UNSIGNED_BYTE' | 'UNSIGNED_SHORT';
        encoded: boolean;              // true -> decodifica: min + raw * (max - min)
      } | null;
      texture: {
        file: string;
        channel: 'R' | 'G' | 'B' | 'A';
        width: number;
        height: number;
        alignment: 'corner' | 'center';
        firstRow: 'v0' | 'v1';
      } | null;
    }>;
  }>;
  source?: Record<string, unknown>;    // es. metadati terreno
}
```

### Regola Critica WebGPU: Packing Attributi (`≤ 7` Vertex Buffers)
WebGPU garantisce come baseline **`maxVertexBuffers = 8`**.
Usando i **Pack slots (`vec4`)** di Forge in `Export model`:
- Esempio: `_pack0` (`vec4`) = `(daoP.xyz, ao)`, `_pack1` (`vec4`) = `(daoN.xyz, thickness)` → con `position`, `normal`, `uv` si resta a **5 vertex buffer totali** (ben sotto il limite di 8) e con storage `uint16` normalizzato (`encoded: true`, shared range su `daoP`/`daoN`).

---

## 3. Decode in TSL (WebGPU) nel Nuovo Template

### 3.1 Self-Shadowing 6-Axis (`daoP` + `daoN`) & Directional Thickness (`dthP` + `dthN`)
Helper già disponibile in `src/engine/backends/three-webgpu/tsl/commonNodes.ts` → **`evaluate6AxisNode(neg6, pos6, dirLocal, useL2)`**:

```ts
import { modelWorldMatrixInverse, vec4 } from 'three/tsl';
import { GltfAssetLoader } from '@backends/three-webgpu/GltfLoader';
import { evaluate6AxisNode } from '@backends/three-webgpu/tsl/commonNodes';
import { manifestLayerNode } from '@backends/three-webgpu/tsl/manifestNodes';

// `asset` = LoadedGltfAsset, `mesh` = una THREE.Mesh al suo interno
const layers = GltfAssetLoader.findManifestMesh(asset.manifest!, mesh)!;

// Luce in spazio oggetto (object space, lo spazio dei bake di Forge)
const lightLocal = modelWorldMatrixInverse.mul(vec4(uLightPos.sub(worldPos), 0.0)).xyz.normalize();

// Trova l'attributo (anche dentro _pack0 / _pack1) e applica il range del manifest
const daoP = manifestLayerNode(layers, 'daoP', 3);
const daoN = manifestLayerNode(layers, 'daoN', 3);

const rawShadow = evaluate6AxisNode(daoN, daoP, lightLocal);
// Remap opzionale come in Forge Production View (es. remap = vec3(3.0, 0.3, 1.45))
const selfShadow = rawShadow.mul(3.0).max(0.0).pow(0.3).mul(1.45).min(1.0);
const ao = manifestLayerNode(layers, 'ao', 1);
const thickness = manifestLayerNode(layers, 'thickness', 1);
```

> **Non leggere `_pack0` / `_pack1` direttamente.** I canali sono normalizzati `0..1` e ogni layer ha il suo range: `daoP` e `daoN` ne hanno di distinti. Su CPU usa `decodeManifestLayer(layers, name, (n) => geometry.getAttribute(n))` da `@assets/AssetManifest`. Unità e gamma dei valori: [`animated-thickness-pca.md`, § 10](../techniques/animated-thickness-pca.md#10-bake-statico-v1-decodifica-i-range).

### 3.2 Lettura Range Metrici da Texture (`alignment: 'corner' | 'center'`)
- Texture `heightmap` / `sedimentDepth` da Terrain usano `alignment: 'corner'` (`u = i / (W - 1)`); texture UV standard usano `alignment: 'center'` (`u = (i + 0.5) / W`).
- Valore fisico in metri: `value = range.min + sample * (range.max - range.min)`.

### 3.3 Asset Speciali (SDF / Impostor / Tetrahedra)
- **SDF Volume**: carica le slice in `THREE.Data3DTexture` (`HalfFloatType`, filtro trilineare garantito su tutti i device WebGPU), scala la posizione mondo nei bounds del JSON e campiona `texture3D(sdfTex, uvw).r` per collisioni particelle, soft shadows o raymarching locale.
- **Impostor Crowd**: usa `InstancedBufferGeometry` con gli atlanti octahedral/hemi-octahedral esportati da Forge + relighting 6-axis + parallax 3-view + swap automatico a LOD mesh vicino alla camera.
- **Tetrahedra Soft Body**: simula i tetraedri del JSON esportato (XPBD / Ten Minute Physics) e applica GPU barycentric skinning + normali da matrice cofattore del deformation gradient `F = Ds * DmInv`.
  - Passo fisso, presa e limiti in [`xpbd-soft-body.md`](../techniques/xpbd-soft-body.md). Per reti interne che crescono (rami, vasi, cavi) vedi [`branching-networks.md`](../techniques/branching-networks.md): procedura offline, non inclusa in Forge.

### 3.4 Spessore su Mesh Animate (sperimentale)
`dthP` / `dthN` descrivono **una sola posa**. Per una clip nota in anticipo vedi la ricetta [`docs/techniques/animated-thickness-pca.md`](../techniques/animated-thickness-pca.md): ancoraggi, PCA temporale, decodifica WGSL e CPU, costi e limiti. Forge **non** esporta ancora questo payload e il template non ha un loader dedicato.

---

## 4. Ricette Rapide in Forge per Ogni Tipo di Scena

| Esigenza del Progetto | Grafo consigliato in Forge | Output nel Template |
|---|---|---|
| **Hero Mesh con ombre morbide senza shadow map** | `Load file` → `Densify` (opz.) → `Self shadow (6 axes)` → `AO` → `Thickness` → `LOD` → `Export model` (`_pack0`, `_pack1`, `meshopt`) | 1 `.glb` con `extras.assetManifest` |
| **Prop su Terreno con AO di contatto** | `Terrain` + `Load file` → `Combine` → `AO` (All meshes) → `Select meshes` (solo prop) → `Export model` | Prop con contatto realistico sul terreno |
| **Scena Diorama / Paesaggio WebGPU** | `Terrain` → `Layered material` → `Material bake` → `Set material` → `Export model` + `Channel pack` (masks) → `Save texture` | `.glb` terreno + texture maschere/heightmap |
| **Folla / Foresta / Rocce a 10.000+ istanze** | `Load file` → `Self shadow` + `AO` → `LOD` + `Impostor` (relightable) → `Export model` + `Save impostor` | LOD vicini + Impostor lontani in 1 draw call |
| **Collisioni GPU / Effetti Volumetrici su Mesh** | `Load file` → `SDF volume` (`128³`) → `Save SDF` | Atlante SDF → `Data3DTexture` in compute shader |
| **Mesh con Camera su Percorso Vincolato** | `Load file` → `Remove hidden faces` (camera path) → `LOD` → `Export model` | -40% / -60% triangoli senza perdita visiva |
