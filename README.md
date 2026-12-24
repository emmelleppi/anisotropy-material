# cymbal-configurator

Online: <https://cymbals.emmelleppi.me/>

Configuratore 3D di piatti per batteria in **Vite + TypeScript (strict) + Three.js WebGPU / TSL**, costruito sul template `emmelleppi-template` (core agnostico rispetto al backend GPU, fallback WebGL2 automatico).

Stato attuale: un piatto parametrico a dimensioni reali (tipo, diametro, peso, campana, profilo, rastremazione), orbitabile e descritto per intero dalla query string, ad esempio `/?type=china` o `/?type=ride&size=22&weight=heavy`. Lega, martellatura, tornitura e finitura sono procedurali: prova `/?finish=brilliant&hammer=rings`, `/?lathe=none` (grezzo) o `/?cover=bands&lathe=skim&hp=1`. `?view=hero|top|bell|edge|profile|under` sceglie l'inquadratura. Vincoli di stack e piano dei lavori in [`docs/PROJECT_SPEC.md`](docs/PROJECT_SPEC.md).

Viste di dettaglio: [bordo e impronte](https://cymbals.emmelleppi.me/?view=edge), [campana](https://cymbals.emmelleppi.me/?view=bell), [asta a base piatta](https://cymbals.emmelleppi.me/?view=stand). Confronti visivi: [piatto](docs/screenshots/look-handling.jpg) · [asta](docs/screenshots/stand-comparison.jpg).

## Suono

Tocca il bordo del [Crash leggero da 22″](https://cymbals.emmelleppi.me/?size=22&grams=2012) e varia **Strike strength**. Il piatto oscilla sull'asta e si flette di più se è grande e sottile. Con la riduzione del movimento attiva resta fermo e continua a suonare.

**Sound engine** parte da **Predictive · beta**, che stima la risposta dalla costruzione e usa Neural per le configurazioni fuori copertura. Restano disponibili [Hybrid](https://cymbals.emmelleppi.me/?sound=hybrid), [Neural · beta](https://cymbals.emmelleppi.me/?sound=neural) e [Neural · match](https://cymbals.emmelleppi.me/?sound=matched). [Ascolto alla cieca: registrazione, Hybrid e Neural](https://cymbals.emmelleppi.me/audio/?sample=bell) · [Fonti e licenze](public/audio/credits.txt) · [Metodo e limiti](docs/PROJECT_SPEC.md#fase-5--suono).

**Compare sounds · A/B**: premi **Save A**, cambia motore o un parametro del piatto e ascolta con **Play A** e **Play B**. **Loop A/B** alterna i piatti ogni tre secondi. Scegli il raggio d'impatto e la forza comuni. **Match loudness** attenua il suono più forte in base all'energia ponderata K dei primi tre secondi. A conserva piatto e motore fino a **Replace A** o al ricaricamento della pagina, B segue il configuratore. Una modifica, un tocco sul piatto o la chiusura del pannello interrompono il ciclo.

I dati sono già inclusi. Solo per rigenerarli offline (Python con NumPy e SciPy), usa gli ZIP originali di [Crash Cymbal Sounds v1](https://doi.org/10.17632/9tytvdxd24.1) e [Big Rusty](https://audizer.com/sample-packs/big-rusty-wav.zip) conservati fuori dal repository:

```bash
pnpm bake:modes
pnpm bake:audio /path/crash-dataset.zip /path/big-rusty-wav.zip
pnpm fit:audio /path/crash-dataset.zip
# Solo per riaddestrare le reti: PyTorch 2.8.0 nel Python attivo
pnpm train:audio /path/crash-dataset.zip /path/big-rusty-wav.zip
pnpm check:audio /path/crash-dataset.zip --drums /path/big-rusty-wav.zip --export
```

`fit:audio` ricalcola le correzioni sui primi dieci colpi di ciascun Crash. `check:audio` usa le riprese 11–15 per misurare centroide, picchi, decadimento, apertura, densità spettrale e rapporto tonale/rumore. `--drums` aggiunge i colpi medi di Ride, campana, China e hi-hat aperto. `--export` aggiorna gli estratti WAV della prova alla cieca e il [confronto fra torniture e finiture](https://cymbals.emmelleppi.me/audio/#surface). Dopo modifiche alla sintesi esegui anche `pnpm check:parameters` (120 coppie e piccole variazioni sul bordo, senza ZIP), `pnpm check:strike` e `pnpm check:ui`.

Per ripetere la verifica su due kit esterni aggiungi `--unseen /path/unruly-snares-wav.zip --unseen /path/virtuosity-jazz-wav.zip` a `check:audio` ([Unruly](https://audizer.com/free-drum-kits/unruly-snares/), [Virtuosity Jazz](https://audizer.com/free-drum-kits/virtuosity-jazz/)). Per verificare Neural senza archivi usa `pnpm check:parameters --neural` e `pnpm check:strike --neural`.

### 93 preset Zildjian

Apri il [configuratore con Neural · match](https://cymbals.emmelleppi.me/?view=top&sound=matched). In **Reference preset** scegli un modello, poi suona il bordo o, per i Ride, anche l'arco e la campana. In **Compare sounds** salva A, passa a **Neural · beta** e alterna A e B per sentire l'effetto della calibrazione. I controlli delle lavorazioni sono stime modificabili. Fuori dalle configurazioni compatibili il suono torna a Neural.

`pnpm match:zildjian` ripete la ricerca e la verifica dai livelli spettrali aggregati in `scripts/assets/zildjianLevels.json` (ambiente di `bake:audio`, senza registrazioni o rete). Con `--export` rigenera `src/configurator/zildjianEQ.json`. [Metodo e limiti](docs/PROJECT_SPEC.md#calibrazione-zildjian).

### Confronto con quattro piatti Paiste

[Ascolta le registrazioni e apri i preset](https://cymbals.emmelleppi.me/audio/paiste/?model=innovations). Il confronto separa le specifiche di base, le lavorazioni stimate e la correzione timbrica **Neural · match**. I link conservano il motore (`sound=matched`) e la forza (`strength=10`…`100`). In **Compare sounds** salva A, passa a **Neural · beta** e confronta sul bordo per isolare l'effetto dell'EQ.

Per ripetere la ricerca offline usa `pnpm match:paiste /path/to/salamander-drumkit/Samples` (Python, NumPy, FFmpeg e ambiente di `bake:audio`). Aggiungi `--export` per rigenerare `src/configurator/matchEQ.json`, gli estratti e le misure in `public/audio/paiste/`. La [revisione di Salamander Drumkit](https://github.com/studiorack/salamander-drumkit/tree/8b6faa8847b4c02f4b5dd42c1836c28ffbe89d33) contiene i FLAC `crash1_OH_*`, `crash2_OH_*`, `china2_OH_*` e `splash1_OH_*`. [Metodo, vincoli e fonti delle specifiche](docs/PROJECT_SPEC.md#confronto-paiste).

## Quick Start

```bash
pnpm install
pnpm dev
```

Apri `http://localhost:3000/?debug&stats` per attivare Tweakpane + OrbitControls + HUD prestazioni (FPS, CPU ms, GPU ms hardware, draw call).

## Query Parameters supportati (`Settings.ts`)

| Parametro | Esempio | Prod | Effetto |
|---|---|---|---|
| `debug` | `?debug` | no | Carica lazy Tweakpane + abilita OrbitControls |
| `stats` | `?stats` | sì | Mostra HUD FPS / CPU ms / GPU ms / draw call / backend |
| `backend` | `?backend=webgl` | sì | Forza fallback WebGL2 per A/B test contro WebGPU |
| `dpr` | `?dpr=1` | sì | Forza device pixel ratio |
| `scale` | `?scale=0.75` | sì | Scala risoluzione di rendering interna (`0.25..1.0`) |
| `fixTime` | `?fixTime=2.5` | no | Congela il clock a `t = 2.5s` (frame deterministico per visual regression) |
| `skipIntro` | `?skipIntro` | no | Salta la durata minima del preloader |
| `hideUi` | `?hideUi` | no | Nasconde overlay UI |
| `section` | `?section=detail` | no | Salta direttamente a una sezione |

## Struttura

- `AGENTS.md` — Indice rapido e regole architetturali per AI coding agent
- `docs/context/01..10-*.md` — 10 file di contesto verticali (architettura, glTF/GLB & asset, rendering/post-processing, lighting/GI/shader, GPGPU/compute, ottimizzazioni, camera/motion/UI, strategia multi-backend WebGPU, pipeline asset & bake con `forge`, workflow agentic end-to-end)
- `docs/techniques/` — ricette opzionali non incluse nel bundle, con costi, limiti e prove numeriche ([indice](docs/techniques/README.md))
- `src/engine/core/` — `Engine`, `SceneManager` (multi-scena con `switchScene()`), `FallbackOverlay` (`requireWebGPU` & `onDeviceLost`), `Settings`, `Capabilities`, `Signal` (con `AbortSignal`), `TaskQueue`, `Types` (zero import `three`)
- `src/engine/math/` & `motion/` — `math`, `ease` (`i1..i6`, `o1..o6`, `io1..io6`, `cubicBezier`), `Motion`, `Timeline`, `SplitText`, `TextReveal`, `SecondOrderDynamics`, `BrownianMotion`, `Tween`
- `src/engine/input/` — `InputManager`, `ScrollManager` (scroll 100% nativo 1:1 non-smooth di default, accessibile via tastiera + `ScrollDomRange`), `DomRectSync` (DOM ↔ 3D NDC, Three.js scissor & WebGPU top-down scissor a zero layout thrash)
- `src/engine/assets/` — `AssetManager` (Promise + `AbortSignal` + concurrency)
- `src/engine/audio/` & `media/` — `AudioManager` (Web Audio unlock, gruppi volume, auto-mute su cambio tab, riverbero stereo procedurale), `RafVideo` (promise-safe + `requestVideoFrameCallback`)
- `src/engine/ui/` — `BmFontLayout` (motore layout MSDF/BMFont backend-agnostic)
- `src/engine/backends/` — contratto `RenderBackend` + `three-webgpu/` (`ThreeWebGPUBackend`, `post/` 100% custom: `PostStack`, Jimenez Karis `bloom`, 512² SRAM `fftBloom`, `lensFlare`, 2-pass `bokeh`, 0-mat4 `gtao`, zero-copy ping-pong `traa`, `fxaa` Lottes, `mastering` AgX/ACES/Neutral + CAS-lite + PCG32 grain + TPDF IGN dither; `ui3d/` `MsdfText` & `SdfPanel` in puro `NodeMaterial`; `MaterialRegistry`, `GltfAssetLoader` con `stripMaterials` & Forge `AssetManifest`, `EnvironmentHelper`, `CameraRig`, `deferDestroy`, `setupDefaultGui`, nodi TSL)
- `src/scenes/CymbalScene.ts` — scena del configuratore (camera orbitabile, texture, controlli `?debug`)
- `src/scenes/cymbal/geometry.ts` — solido di rivoluzione con spessore, bordo e foro
- `src/scenes/cymbal/material.ts` — bronzo lavorato in TSL: tornitura da LUT cotta, ossido, riflessi dello studio cotto in Blender
- `src/scenes/cymbal/hammerBake.ts` — colpi di martello stampati in una mappa di profondità
- `src/scenes/cymbal/mount.ts` — cromo, metallo fuso, filettatura, nylon, feltro e gomma. I feltri si adattano alla campana e i riflessi seguono lega, finitura e oscillazione del piatto.
- `pnpm bake:stand` — `scripts/assets/build_stand.py` modella l'asta a base piatta in Blender e genera `public/models/stand.glb` con occlusione per vertice e `public/textures/hardware.png` con i dettagli di lavorazione.
- `src/scenes/cymbal/floor.ts` — pavimento dello studio con ombre analitiche di piatto e treppiede
- `src/scenes/cymbal/studio.ts` — lettura dello studio cotto (`studio-env.png`) e BRDF d'ambiente, condivise da piatto e asta
- `scripts/assets/bake_surface_maps.py` — cuoce `lathe.png` (tornitura), `metal-detail.png` (ondulazione e ossidazione) e `wear.png` (graffi, inclusioni e aloni) con `pnpm bake:maps`, via Blender headless
- `scripts/assets/bake-felt.js` e `bake-prints.js` — `pnpm bake:felt` e `pnpm bake:prints` rigenerano i dettagli di lana e impronte sintetiche. Richiedono Baku (`ba`, provato con 0.7.2) solo per la rigenerazione. Le mappe sono già incluse.
- `scripts/assets/bake_studio_env.py` — modella lo studio fotografico, lo renderizza a 360° in Cycles e scrive `studio-env.png` prefiltrato, con `pnpm bake:env`
- `src/configurator/` — modello dati del piatto, senza dipendenze GPU: spec, catalogo, forma fisica, colpi di martello, parametri di superficie, stato in URL
- `src/scenes/sceneConfig.ts` — valori estetici approvati

## Scripts

CI: lint, typecheck, test e build. `golden`, `smoke:*`, `check:*` e `bench` richiedono Chrome e una GPU, quindi vanno eseguiti in locale.

- `pnpm dev` — server di sviluppo
- `pnpm dev:https` — server di sviluppo HTTPS locale (necessario per test WebGPU/giroscopio su iPhone/Android via LAN)
- `pnpm test` — suite di unit test zero-dep (`node --test`)
- `pnpm lint` / `pnpm format` — lint e formattazione Biome
- `pnpm golden` / `pnpm golden:update` — smoke test WebGPU headless + confronto visivo deterministico su `?fixTime=2.5&hideUi&dpr=1`
- `pnpm smoke:post` — test live WebGPU/WebGL2 su tutti i pass di `PostStack`, con verifica dell'API grafica realmente usata dal canvas
- `pnpm check:look` — pannello `?debug`: passi spenti davvero, preset salvato, ripristinato e ricaricato con lo stesso frame
- `pnpm check:passes` — effetto misurato dei pass opzionali su scene sintetiche con risposta nota, in WebGPU e WebGL2
- `pnpm check:temporal` — stabilità della TRAA con history attiva: tremolio a posa ferma e scie in movimento, in WebGPU e WebGL2
- `pnpm check:strike` — clicca il piatto in Chrome headless: campana, arco e bordo devono far partire suoni diversi, lo sfondo nessuno
- `pnpm check:ui` — guida il pannello del configuratore in Chrome headless: i controlli cambiano piatto e link, il pannello non suona
- `pnpm smoke:release` — build e prova della versione servita: nessuno strumento di sviluppo, query pubbliche, fallback WebGL2, file e richieste
- `pnpm bench` — benchmark della build servita: p50/p95 di CPU e GPU, frame in ritardo, memoria GPU e risorse create a regime. Confronti con `--query`
- `pnpm og:update` — rigenera `public/og-image.png` (`1200×630`) e `public/apple-touch-icon.png` (`180×180`) dalla scena WebGPU live
- `pnpm bake -- --in assets/raw/model.glb --preset hero-bake --name hero --out public/models --json` — bake/ottimizzazione WebGPU headless via Forge CLI
- `pnpm bake:presets` — elenca i preset disponibili in Forge CLI
- `pnpm typecheck` — `tsc --noEmit`
- `pnpm build` — typecheck + build produzione
- `pnpm preview` — preview locale della build
