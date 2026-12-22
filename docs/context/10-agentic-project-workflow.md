# 10 — Workflow End-to-End per Agentic Coding (Zero-to-Ship)

Guida operativa per avviare ogni nuovo progetto 3D WebGPU lavorando in **agentic coding** in modo autonomo dall'idea iniziale fino alla build di produzione ottimizzata.

---

## Panoramica del Ciclo (6 Fasi)

```text
FASE 0 · Bootstrap    → Duplica template, imposta brief & vincoli (budget FPS, device, stile)
FASE 1 · Design Tech  → L'agent legge i soli docs/context/* pertinenti e propone un piano tecnico
FASE 2 · Asset & Bake → Prepara/genera/cuoce asset in Forge → esporta GLB + assetManifest + texture
FASE 3 · Vertical Slice → Scena funzionante end-to-end (camera, luci, materiali TSL, interazione)
FASE 4 · Look-Dev & FX → Compute shaders, PostProfile per sezione, micro-motion, audio, UI
FASE 5 · Hardening    → Mobile/WebGL2 test, profiling ?stats, budget VRAM/draw call, zero-alloc audit
FASE 6 · Ship         → pnpm build pulito, smoke test preview, deploy
```

---

## FASE 0 — Bootstrap del Nuovo Progetto (2 minuti)

1. Copia la cartella del template in una nuova directory di progetto e inizializza git:
   ```bash
   cp -R "/Users/marcoludovicoperego/Documents/personal projects/emmelleppi-template" <nome-progetto> &&
     cd <nome-progetto> &&
     rm -rf .git dist node_modules examples/vgpu/dist examples/vgpu/node_modules &&
     git init -b main && pnpm install
   ```
2. Aggiorna `package.json` (`name`), `index.html` (`<title>` e sezioni DOM se scroll-driven) e avvia:
   ```bash
   pnpm dev
   ```
   Apri `http://localhost:3000/?debug&stats`.

---

## FASE 1 — Avvio Zero-Effort (`"leggi il contesto"`) & Piano Tecnico

Il workflow è già impostato come **comportamento di default in `AGENTS.md` e `CLAUDE.md`**.
Quando apri una nuova chat sul progetto appena duplicato, ti basta scrivere:

> **`leggi il contesto`**

L'agent rileverà automaticamente l'assenza di `docs/PROJECT_SPEC.md`, **non scriverà codice subito**, e ti farà 6 domande mirate su:
1. **Stack / Backend GPU** (`three-webgpu`, `typegpu`, `vgpu`, `native-webgpu`, o altro)
2. **Concept & Mood**
3. **Formato & Interazione** (scroll, orbita, gioco, widget SDK)
4. **Asset & Forge** (procedurale, mesh esterne da cuocere in Forge, terreni, mix)
5. **Target & Budget** (desktop+mobile / fallback WebGL2 / desktop WebGPU spinto)
6. **UI, Audio & Extra**

Appena rispondi, l'agent:
1. Legge **solo** i file pertinenti in `docs/context/`. Se il concept chiede una tecnica particolare (liquidi, corpi morbidi, superfici che si fondono), parte dall'indice [`docs/techniques/`](../techniques/README.md).
2. Genera **`docs/PROJECT_SPEC.md`** con il blocco vincolante **`## Stack & Look Lock`** (`backend`, `shaderLanguage`, `colorPipeline`, `allowedDependencies`, URL deterministico `?fixTime=2.5&hideUi&dpr=1`), l'architettura scene, la strategia lighting/shadow/compute, `PostProfile`, i rischi prestazionali e **la lista esatta degli asset da preparare/cuocere in Forge**.
3. Se hai scelto un backend diverso da `three-webgpu`, rimuove `src/engine/backends/three-webgpu/` + `three` da `package.json` e crea `src/engine/backends/<backend>/` sullo stesso contratto `RenderBackend`, partendo da `examples/vgpu/` se hai scelto `vgpu` (garanzia compile-time anti-drift!).
4. Mantiene separati i valori estetici approvati in **`src/scenes/sceneConfig.ts`** (inviolabili durante refactor tecnici) e verifica ogni iterazione sullo stesso frame deterministico `?fixTime=...&hideUi&dpr=1`.
5. Nelle sessioni successive, scrivendo di nuovo `leggi il contesto`, l'agent leggerà `docs/PROJECT_SPEC.md` (rispettando `Stack & Look Lock`), riassumerà in 3 righe a che fase sei arrivato e ripartirà esattamente da lì!

---

## FASE 2 — Creazione (Baku) & Baking Automatico via `forge-cli` (100% Agente)

Non serve più aprire Forge a mano per i bake standard — l'agente esegue tutto direttamente da shell:

1. **Genera/salva gli asset raw** (es. tramite Baku o Blender) dentro `assets/raw/<nome>.glb` (fuori da `public/` così i raw pesanti non finiscono mai nella build!).
2. **L'agente lancia `pnpm bake` (headless WebGPU CLI di Forge)** scegliendo il preset adatto dal piano in `docs/PROJECT_SPEC.md`:
   - *Hero mesh*: `pnpm bake -- --in assets/raw/hero.glb --preset hero-bake --name hero --out public/models --json`
   - *Prop con LOD*: `pnpm bake -- --in assets/raw/prop.glb --preset game-ready --name prop --out public/models --json`
   - *Terreno*: `pnpm bake -- --preset terrain --terrain-preset <nome> --name terrain --out public/models --json`
   - *SDF / Impostor / Soft-body*: `--preset sdf | impostor | soft-body`
   - *Grafo custom*: `--graph my-graph.json --params overrides.json`
3. **Handshake automatico via `--json` + `extras.assetManifest`**:
   - L'agente legge subito `files`, `manifest` (nomi attributi `_pack0`/`_pack1`, bounds, range, triangoli) e `backend: "webgpu"` direttamente dall'output JSON del comando, e passa subito alla Fase 3!
   - *(Apri la UI visuale di Forge su `:5175` solo se vuoi fare art-direction interattivo su un terreno complesso o costruire un nuovo grafo custom da salvare come `forge-graph.json`.)*

---

## FASE 3 — Vertical Slice Funzionante (Prompt #2 all'Agent)

Costruisci subito uno scheletro completo che giri nel browser invece di perfezionare un singolo shader isolato.

### Template di Prompt #2
```text
Gli asset esportati da Forge sono in public/models/ e public/textures/.
Implementa il vertical slice completo della scena sostituendo DemoScene:
1. Carica i GLB tramite GltfAssetLoader (leggendo extras.assetManifest) e le texture tramite AssetManager.
2. Imposta CameraRig, lighting/shading TSL (usando evaluate6AxisNode / commonNodes dove applicabile)
   e la struttura delle sezioni scroll/stati con PostProfile dedicati.
3. Collega i controlli principali nel pannello ?debug (Tweakpane) così posso fare art-direction live.
4. Rispetta tutte le regole in AGENTS.md (zero alloc in update, TSL/WGSL pitfalls, dispose completo).
5. Verifica con `pnpm build`.
```

---

## FASE 4 — Look-Dev Iterativo, Effetti & Compute (Loop Veloce)

Qui lavori in iterazioni brevi e focalizzate (una feature per prompt, citando il file verticale giusto se serve):

- **Tuning visivo rapido**: apri `?debug&stats`, regola i parametri in Tweakpane (esposizione, bloom, colori, camera, velocità, shader params), premi **Save** nella cartella Look Preset e passa `look-preset.json` all'agent, che fissa i valori approvati in `sceneConfig.ts`. **Load** riprende una variante, **Reset** torna al look iniziale. Il file contiene solo il profilo di default: quelli legati allo scroll restano in `sceneConfig.ts`.
- **Aggiunta moduli verticali mirati**:
  - *"Aggiungi uno sciame di 32k particelle in WebGPU Compute con collisione contro l'SDF esportato da Forge (`docs/context/05` + `09`)."*
  - *"Passa il bloom a 2D FFT optical bloom in SRAM o aggiungi un custom TRAA zero-copy (`docs/context/03`)."*
  - *"Aggiungi interazione cursore con ScreenPaint curl trail o 1-thread GPU ray-march picking (`docs/context/05`)."*
- **Regola d'oro per l'agent**: 1 sottosistema alla volta → `pnpm build` verde dopo ogni step → commit git sui checkpoint puliti.

---

## FASE 5 — Hardening, Profiling & Mobile Audit (Prompt #3 all'Agent)

Prima di chiudere il progetto, fai eseguire un passaggio dedicato di ottimizzazione e verifica (`docs/context/06-performance-optimization.md`):

### Template di Prompt #3
```text
Esegui un audit completo di performance, memoria e compatibilità su tutto `src/`
seguendo docs/context/06-performance-optimization.md e docs/context/08-webgpu-backend-strategy.md:
1. Verifica zero allocazioni (new Vector3/Color/Quaternion/Matrix4, oggetti/array) in update/render.
2. Verifica tutti i limiti WebGPU (<= 8 storage buffer/stage, <= 16 texture/stage, <= 16 KB SRAM,
   <= 7 vertex buffer, nessun texture() implicito in If non-uniformi, select() protetto da /0).
3. Controlla dispose() di ogni risorsa GPU/listener, releaseAfterUpload sulle DataTexture grandi,
   e mobile tiering (conteggi istanze, risoluzioni, fallback ?backend=webgl).
4. Esegui `pnpm build` e `pnpm bench`; riporta dimensione dei chunk, draw call/triangoli, p95 CPU/GPU
   e risorse GPU create a regime. Con TRAA esegui anche `pnpm check:temporal`; se hai modificato `post/`, `pnpm check:passes`.
```

Controlli manuali rapidi nel browser (3 minuti):
- `/?stats` → verifica **FPS**, **CPU ms**, **GPU ms**, **DC (draw call)** e **TRI**.
- `/?backend=webgl&stats` → verifica che il fallback WebGL2 non esploda (se richiesto dal progetto).
- DevTools Mobile Emulation (iPhone portrait) → verifica **horizontal-FOV preservation**, `1.0 MP` cap statico, **zero risoluzione adattativa** e touch scroll.

---

## FASE 6 — Release & Riuso Conoscenza

1. `pnpm smoke:release` → build e smoke test della versione servita: nessuno strumento di sviluppo nei file, `?debug` ignorato, query pubbliche e fallback WebGL2 funzionanti. Se il progetto cambia HUD, query pubbliche o backend, aggiorna le attese in `scripts/smoke-release.mjs`.
2. **Retro-alimentazione del sistema** (il segreto per migliorare a ogni progetto):
   - Hai costruito un grafo utile in Forge? Salvalo in **`My pipelines`**.
   - Hai scoperto un nuovo trick TSL/WGSL o un fix driver importante? Fai aggiornare dall'agent il relativo file `docs/context/0X-*.md` anche nel template master così ogni progetto futuro parte ancora più avanti!
