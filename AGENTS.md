# AGENTS.md — WebGPU 3D Creative Template

Template moderno in **TypeScript (strict) + Vite + Three.js WebGPU / TSL** con core disaccoppiato dal backend GPU e libreria verticale di tecniche real-time 3D/WebGPU + pipeline asset **Forge**.

---

## Protocollo di Default — Quando l'utente scrive `"leggi il contesto"` (o avvia un nuovo progetto)

Segui **sempre** questo flusso automatico (rispondi in italiano; scrivi codice, commenti e nomi tecnici in inglese):

1. **Controlla lo stato del progetto**: verifica se esiste `docs/PROJECT_SPEC.md`.
2. **Caso A — Nuovo progetto (`docs/PROJECT_SPEC.md` NON esiste ancora)**:
   - **NON scrivere ancora codice.**
   - Avvia subito la **Fase 1 (Discovery Guidata)** ponendo all'utente, in un unico messaggio chiaro e conciso, queste 6 domande essenziali (usando lo strumento `question` se disponibile, oppure elenco numerato):
     1. **Stack / Backend GPU**: `three-webgpu` (default, TSL + fallback WebGL2), `typegpu`, `vgpu`, `native-webgpu` (WGSL puro zero-dipendenze), o altro?
     2. **Concept & Mood**: cos'è il progetto, cosa succede visivamente e qual è l'estetica/atmosfera?
     3. **Formato & Interazione**: scroll storytelling a sezioni, showcase/configuratore orbitabile, esperimento/gioco interattivo, o widget embeddabile (SDK headless)?
     4. **Asset & Forge**: 100% procedurale/compute, mesh esterne (Blender/Houdini) da ottimizzare/cuocere in **Forge**, terreno/diorama da generare in **Forge**, o un mix?
     5. **Target & Budget**: desktop + mobile (serve fallback WebGL2?) oppure desktop-only WebGPU spinto (60/120 fps)?
     6. **UI, Audio & Extra**: servono overlay HTML/tipografia sincronizzati al 3D, audio reattivo/spaziale, o canvas puro?
   - Dopo le risposte dell'utente:
     1. Leggi **solo** i file pertinenti in `docs/context/` (includi sempre `08-webgpu-backend-strategy.md`, `09-forge-asset-pipeline.md` se ci sono asset/bake, e `10-agentic-project-workflow.md`).
     2. Scrivi **`docs/PROJECT_SPEC.md`** iniziando con il blocco vincolante **`## Stack & Look Lock`** (`backend`, `shaderLanguage`, `assetFormat`, `colorPipeline`, `allowedDependencies`, `goldenCheckUrl` con `?fixTime=...&hideUi&dpr=1`), seguito da architettura scene, lighting/shadow/compute, `PostProfile`, **lista esatta degli asset/bake da esportare da Forge** e checklist fasi.
     3. Se il backend scelto NON è `three-webgpu`, rimuovi fisicamente `src/engine/backends/three-webgpu/` e `three` da `package.json`, installa il backend scelto (o zero deps per `native-webgpu`) e implementa `src/engine/backends/<backend>/` sul contratto `RenderBackend`. Per `vgpu` parti da `examples/vgpu/`, seguendo il suo README.
     4. Elimina `examples/` e il job `example-vgpu` da `.github/workflows/ci.yml`: servono solo al template.
     5. Chiedi conferma del piano e accompagna l'utente passo-passo dalla **Fase 2 (Forge)** alla **Fase 6 (Ship)**.
3. **Caso B — Progetto già avviato (`docs/PROJECT_SPEC.md` esiste)**:
   - Leggi **sempre prima** `docs/PROJECT_SPEC.md` (rispettando rigorosamente `## Stack & Look Lock`!) e i soli `docs/context/0X-*.md` rilevanti per il passo corrente.
   - Riassumi in 3 righe a che fase del workflow sei arrivato e chiedi conferma su come proseguire.

---

## Principi non negoziabili

1. **Stack & Look Lock inviolabile**: non cambiare backend GPU, color pipeline o librerie rispetto a `docs/PROJECT_SPEC.md`, e **non alterare i valori estetici congelati in `src/scenes/sceneConfig.ts`** durante refactor/ottimizzazioni se l'utente non ha richiesto modifiche visive.
2. **Core disaccoppiato dal backend GPU**: non importare `three` (né altri backend GPU) dentro `src/engine/core/`, `src/engine/math/`, `src/engine/motion/`, `src/engine/input/`, `src/engine/assets/` o `src/engine/debug/`. Tutto il codice GPU vive dentro `src/engine/backends/<backend>/` e `src/scenes/`.
3. **Determinismo per Regression Check**: deriva sempre le animazioni dal clock controllato dell'engine (`ctx.elapsed` / `backend.uTime`), mai da `Date.now()` o `THREE.TSL.time` non deterministico, così `?fixTime=<sec>&hideUi&dpr=1` produce frame identici ad ogni iterazione.
4. **Zero allocazioni nel frame loop**: mai creare `new Vector3()`, `new Color()`, `new Quaternion()`, oggetti o array temporanei dentro `update(dt)` / `render(dt)`. Usa scratch pre-allocati a livello di modulo (`_v0`, `_q0`, `_c0`).
5. **Disciplina Materiali, AA & TSL / WGSL**:
   - **MAI usare materiali PBR Three.js** (`MeshStandardMaterial`, `MeshPhysicalMaterial`, `MeshStandardNodeMaterial`, `MeshPhysicalNodeMaterial`) né **`THREE.Light`**: usa sempre **`THREE.NodeMaterial`** custom in TSL (lighting analitico GGX/EON/L2 SH/6-axis bake) e `MaterialRegistry` con `stripMaterials: true` sui GLB.
   - **Evita nodi TSL stock pesanti** (`TRAANode`, `DepthOfFieldNode`, `GTAONode` stock, `mx_noise_*` multi-ottava in fragment senza LUT): preferisci pass domain-specialized leggeri (`docs/context/03`).
   - **AA di default = `SMAA`** (post-tonemapping in spazio percettivo) oppure **`TAA`/TRAA** se il progetto usa MRT `velocity`. **MSAA è sempre OFF di default (`antialias: false`)** e si attiva solo se richiesto esplicitamente (`useMSAA: true`).
   - Con `aaMode: 'taa'`, ogni `positionNode` animato nello shader deve usare `animatedPositionNode(current, previous)` (`tsl/motionNodes.ts`): senza la posizione precedente la TRAA trema anche a scena ferma. Verifica con `pnpm check:temporal`.
   - Crea tutti i `uniform(...)` e i grafi `Fn(...)` una sola volta in `init()`; muta solo `.value` in `update(dt)`.
   - Dentro `If(...)` non-uniformi usa sempre `.sample(uv).level(lod)` o `textureLoad` (mai `texture()` con derivate implicite).
   - Proteggi i denominatori dentro `select()` (valutato eagerly in WGSL) e usa `.toVar()` / `.setLayout()` per evitare code bloat WGSL.
   - Rispetta i limiti hardware WebGPU baseline: `≤ 8` storage buffer/stage, `≤ 16` texture/stage, `≤ 16 KB` workgroup shared memory, `≤ 7` vertex buffer.
   - Accoda i compute shader tramite `backend.enqueueCompute(...)` per un solo submit batch per frame.
6. **Risoluzione statica (MAI risoluzione adattativa!) & iOS WebKit safety**:
   - **MAI usare risoluzione adattativa / adaptive DPR / dynamic resolution scaling a runtime** (a meno di direttiva esplicita dell'utente). La risoluzione deve restare **100% fissa e deterministica** per il viewport corrente.
   - Usa solo cap statici al resize: `dpr = Math.min(1.5, devicePixelRatio)`, pixel budget statico (`2560×1440` desktop, `1.0 MP` mobile), `dt <= 1 / 20`, resize debounced e `deferDestroy` su WebGPU.
7. **Cleanup completo**: ogni risorsa GPU (geometry, material, texture, storage buffer, RT) e ogni listener DOM deve essere liberato in `dispose()`.
8. **Scroll nativo 1:1 e accessibile via tastiera**: mantieni `scroll.smooth = false` di default (sincronizzazione 1:1 senza lag tra DOM e 3D leggendo `window.scrollY` nel RAF), non intercettare mai i tasti di navigazione/scroll (`Arrow`, `Page`, `Space`, `Home/End`, `Tab`), rispetta sempre `prefers-reduced-motion` e usa `<canvas aria-hidden="true" tabindex="-1">`.
9. **Debug tree-shakable**: la GUI di debug (`Tweakpane`) è caricata solo tramite dynamic `import()` quando `?debug` è attivo, ed è esclusa dalle build di produzione (`import.meta.env.DEV`), dove anche le flag dev sono bloccate. Proteggi allo stesso modo ogni nuovo strumento di sviluppo.

---

## Indice dei File di Contesto Verticali (`docs/context/`)

Leggi **solo** i file pertinenti al task su cui stai lavorando:

| File | Quando leggerlo |
|---|---|
| `docs/context/01-architecture-lifecycle.md` | Setup progetto, lifecycle boot, RAF loop, DPR/pixel budget, hybrid scroll, modalità app vs SDK embeddabile, query flags |
| `docs/context/02-assets-formats-loaders.md` | Pipeline glTF/GLB + attributi custom (`_AO`, `_PART`, ecc.), Meshopt/Draco/KTX2, `.sog` Gaussian Splats, GPU channel packing, RGBM, preload a fasi con `AbortSignal` |
| `docs/context/03-rendering-postprocessing.md` | `PostProfile` blendabile, `RG11B10UFloat` HDR + `ditherULP`, MRT/TAA/TRAA/SMAA/MSAA, selective bloom, 2D FFT optical bloom in SRAM, KinoBokeh + depth compression, L2-cached SSR/SSGI, 0-mat4 GTAO, TSL `RenderPipeline` |
| `docs/context/04-lighting-materials-shaders.md` | Custom PBR, equirectangular mip atlas IBL, dynamic LED IBL, exact LTC + EON 2025, chromatic area-light shadows senza shadow map, analytical capsule/SDF/bicubic AO, 2D GI (JFA + 16-frame ring buffer), 3D `Storage3DTexture` light fields, volumetric scattering, Mikkelsen Hex-Tiling, acqua fisica, MSDF |
| `docs/context/05-gpgpu-simulations-animation.md` | Quaternion GPU skinning & VAT, XPBD soft body, Verlet wiggle, GPGPU hair, ScreenPaint fluid, 2D FLIP, crowd FSM + flowfields, lock-free PBD collision, fluidodinamica NSWE/SWE/Kelvin wake, GPU-driven grass, Gaussian Splatting, porting FBO → Compute Shaders |
| `docs/context/06-performance-optimization.md` | Zero-alloc pools, `TaskQueue` / `compileAsync`, 2-dispatch SRAM Hi-Z SPD + indirect culling, Dome-12 Early-Z/HSR, `updateRange` partial uploads, reflection proxies, mobile tiering, iOS WebKit `deferDestroy`, GPU timestamp queries |
| `docs/context/07-camera-input-motion-ui.md` | `SecondOrderDynamics`, `BrownianMotion`, `CameraRig` (dolly zoom, portrait H-FOV, gyro relativo, mouse parallax, OrbitControls), `InputManager`, `ScrollManager`, `DomGLRect`, scissor portals, `RafVideo`, `math`/`ease`/`Tween` |
| `docs/context/08-webgpu-backend-strategy.md` | Contratto `RenderBackend`, differenze WebGL2→WebGPU (NDC Z, UBO alignment, compute shaders, TSL vs WGSL pitfalls), aggiunta backend futuri (`TypeGPU`, `vgpu`, WebGPU nativo) |
| `docs/context/09-forge-asset-pipeline.md` | Uso di `forge` (terreni, bake 6-axis shadow/AO/thickness, SDF, Impostor, Tetrahedra, LOD, hidden-face removal), schema `extras.assetManifest` v1 e decode TSL |
| `docs/context/10-agentic-project-workflow.md` | Workflow completo end-to-end (Fase 0 → 6) per avviare, costruire, ottimizzare e rilasciare un nuovo progetto 3D in agentic coding con Forge + Template |
| `docs/techniques/README.md` | Indice delle ricette opzionali non incluse nel template: spessore animato, ottica dei volumi, superfici implicite, film e vista interna, corpo morbido, reti ramificate, texture accorpate, riflessi screen space. Aprilo solo se il concept ne richiede una |

---

## Comandi rapidi

- `pnpm dev` — server di sviluppo Vite (usa `?debug&stats` per GUI + HUD prestazioni)
- `pnpm dev:https` — server di sviluppo HTTPS locale per test WebGPU/giroscopio su mobile
- `pnpm test` — unit test zero-dipendenze (`node --test`) sui moduli core
- `pnpm lint` / `pnpm format` — lint e formattazione istantanea via Biome
- `pnpm golden` / `pnpm golden:update` — smoke test headless WebGPU + regression check visivo deterministico su `?fixTime=2.5&hideUi&dpr=1`
- `pnpm smoke:post` — smoke test headless WebGPU/WebGL2 su tutti i 7 pass custom di `PostStack` (SMAA, TRAA, FXAA, Pyramid/FFT Bloom, Lens Flare, Bokeh, GTAO, Debug Views, WebGL2 fallback)
- `pnpm check:look` — pannello `?debug`: interruttori dei pass e round trip dei preset del look (stesso file, stesso frame)
- `pnpm check:passes` — misura GTAO, bokeh, bloom, flare e AA su scene sintetiche con risposta nota (`scripts/lib/pass-rig.js`); eseguilo dopo ogni modifica in `post/`
- `pnpm check:temporal` — stabilità della TRAA con history attiva (tremolio a posa ferma, scie in movimento); il golden usa un frame fermo e non può vederli
- `pnpm check:strike` — click sul piatto in Chrome headless: zone diverse, suoni diversi; eseguilo dopo ogni modifica in `src/audio/` o `acoustics.ts`
- `pnpm check:ui` — pannello del configuratore in Chrome headless; eseguilo dopo ogni modifica in `src/ui/`
- `pnpm smoke:release` — build + smoke test della versione servita (assenza di strumenti dev, query pubbliche, fallback WebGL2, file e richieste)
- `pnpm bench` — benchmark della build servita (p95 CPU/GPU, frame in ritardo, memoria e risorse GPU create a regime); `--query` confronta varianti nella stessa esecuzione
- `pnpm og:update` — rigenera automaticamente `public/og-image.png` (`1200×630`) e `public/apple-touch-icon.png` (`180×180`) dallo screenshot WebGPU della scena
- `pnpm bake -- --in assets/raw/hero.glb --preset hero-bake --name hero --out public/models --json` — esegue bake/ottimizzazione WebGPU headless tramite Forge CLI (senza aprire UI)
- `pnpm bake:presets` — elenca tutti i preset CLI, template e terreni disponibili in Forge
- `pnpm bake:maps` — rigenera `public/textures/lathe.png`, `metal-detail.png` e `wear.png` con Blender headless (`scripts/assets/bake_surface_maps.py`, deterministico)
- `pnpm bake:felt` / `pnpm bake:prints` — rigenerano `felt.png` e `prints.png` con Baku (`ba`, sessione `cymbal-look`)
- `pnpm bake:env` — rigenera `public/textures/studio-env.png`, lo studio che il piatto riflette (`scripts/assets/bake_studio_env.py`, Cycles headless) e `src/scenes/cymbal/studioIrradiance.ts`, la sua luce diffusa; dopo, `pnpm golden:update`
- `pnpm bake:stand` — rigenera `public/models/stand.glb`, l'asta del piatto (`scripts/assets/build_stand.py`; con `-- --preview <file.png>` renderizza anche quattro viste di controllo; comprime con `pnpm dlx gltfpack`, quindi serve la rete)
- `pnpm typecheck` — controllo TypeScript strict (`tsc --noEmit`)
- `pnpm build` — typecheck + build di produzione
- `pnpm preview` — preview locale della build di produzione
