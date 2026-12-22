# 01 — Architettura, Lifecycle & Engine Core

## 1. Filosofia Architetturale

Il motore si basa su moduli disaccoppiati con responsabilità singola e stato tipizzato, supportando nativamente due modalità d'uso complementari:

1. **Modalità App Completa**: `Engine` gestisce RAF loop, resize debounced, input, scroll, sezioni, preload e debug.
2. **Modalità Headless / Embeddable SDK**: `Engine` (`autoAttachDom: false`) espone un'API pilotata dall'host esterno (`setSize(w, h)`, `step(dt)`, `isPaused`, `dispose()`) senza possedere alcun RAF o listener globale — ideale per React, Electron, siti editoriali o iframe.

---

## 2. Lifecycle a Fasi (Staged Boot)

Separare il boot in 5 fasi previene stalli sul main thread, race condition con CSS/font e frame-drop all'ingresso:

```text
1. preRun()   -> Probe capacità (WebGPU/WebGL2, AVIF, DPR, mobile), attesa CSS vars (Safari guard),
                 parsing URL query overrides, preload asset critici di primo frame.
2. run()      -> Init RenderBackend (async per WebGPU!), init subsystem leggeri (Input, Scroll, Audio),
                 preInit() della scena (accodamento asset), setup lazy debug tools.
3. preload()  -> Download pesato degli asset con concurrency limitata e AbortSignal + progress smoothed.
4. init()     -> Costruzione mesh/pipeline/buffer GPU, poi draining del TaskQueue (1 shader/risorsa
                 per frame con compileAsync) prima di sbloccare la transizione d'ingresso.
5. start()    -> Attivazione scroll/interazione, jump a ?section se presente, promozione lazy->eager
                 delle <img> DOM a ritmo di 1 immagine per frame dopo 1s.
```

### Two-Phase Tier Boot (per esperienze heavy-GPU)
Per scene con asset pesanti o bake runtime:
- **Phase A**: carica asset tier-indipendenti in parallelo e avvia eventuali bake procedurali/FFT in un **Web Worker** (con timeout fallback `~1500 ms` per tab throttled in background).
- **Phase B**: dopo la rilevazione/selezione del tier (`low` / `medium` / `high`), carica le texture dimensionate al tier ed esegue async shader warmup **solo sulle varianti attive**.

### Safari CSS-Var Boot Guard
Su Safari i fogli di stile possono non essere ancora applicati al primo tick JS. Se il 3D legge palette o breakpoint da CSS custom properties (`--color-bg`, `--color-accent`), fare polling in `preRun()` via `requestAnimationFrame` (con tetto max ~20 frame) finché `getComputedStyle(document.documentElement).getPropertyValue(...)` non restituisce un valore non vuoto.

---

## 3. Ordine Deterministico del Frame Loop

Un ordine rigoroso elimina lag di 1 frame tra input, camera, simulazioni GPU e post-processing:

```ts
// 1. Clamp delta time per tab-switch / stutter (max 50ms = 1/20s)
const dt = Math.min(rawDt, 1 / 20);

// 2. Consume debounced resize UNA sola volta per frame dentro il RAF
if (needsResize) applyResize();

// 3. Motion, Input & Scroll
tweens.update(dt);
input.update(dt);
scroll.update(dt);

// 4. Backend & Scene pre-update
backend.preUpdate(dt);      // reset PostProfile a default, svuota compute queue, tick seed
activeScene.preUpdate(ctx); // blend PostProfile per sezione

// 5. Scene update (CameraRig prima delle simulazioni dipendenti dalla vista, enqueueCompute)
activeScene.update(ctx);

// 6. Rendering & Post-Processing (single batched compute submit + RenderPipeline)
backend.render(dt);

// 7. Post-update & cleanup delta frame
activeScene.postUpdate(ctx);
input.postUpdate();         // reset delta mouse/wheel/click-this-frame
tick++;
```

### Zero-Render Sleep Mode
Quando la tab è nascosta (`document.hidden`) oppure il canvas è completamente coperto da un overlay opaco / sezione puramente HTML (`isRenderSuspended = true`), **saltare completamente** `activeScene.update()` e `backend.render()`. È il risparmio termico/energetico più efficace su laptop e mobile.

---

## 4. DPR, Pixel Budget & Regola "Mai Risoluzione Adattativa"

> **Regola imprescindibile (salvo direttiva esplicita contraria):** **NON usare MAI risoluzione adattativa / adaptive DPR / dynamic resolution scaling basato sugli FPS.** Cambiare risoluzione a runtime introduce micro-stutter, riallocazioni di render target (rischiose su iOS WebKit), shimmer temporale e degrada il determinismo visivo. Se un progetto non tiene 60 fps, si ottimizzano shader/geometria/pass — non si sfoca la risoluzione a runtime.

1. **Cap DPR statico**: `dpr = Math.min(1.5, devicePixelRatio)` (override manuale opzionale `?dpr=`).
2. **Pixel Budget Ceiling statico (calcolato solo al resize)**:
   - Desktop: `maxPixels = 2560 * 1440` (~3.68 MP, riducibile a `1920×1080` per scene estreme).
   - Mobile: `mobileMaxPixels = 1_000_000` (1.0 MP cap termico fisso).
   Se `dprWidth * dprHeight > pixelCap`, scala una sola volta al resize preservando l'aspect ratio (`dprHeight = floor(sqrt(pixelCap / aspect))`).
3. **Internal Render Scale statico (`renderScale = 1.0`)**: fisso a `1.0`; modificabile solo manualmente per debug/test (`?scale=0.75` o Tweakpane), mai variato automaticamente a runtime.
4. **CSS `--vh`**: aggiornato ad ogni resize per evitare salti con le toolbar dinamiche su iOS Safari.

---

## 5. Orchestrazione Scene, Timeline & Scroll

| Pattern | Quando usarlo |
|---|---|
| **Multi-Stage Scene** | Esperienze con mondi 3D indipendenti che si alternano |
| **Linear Frame Timeline** | Storie continue guidate dallo scroll con camera/animazioni baked |
| **DOM-Anchored Sections (`ScrollDomRange`)** | Siti ibridi HTML+WebGL dove il 3D segue sezioni responsive |
| **Finite State Machine + Typed Signals** | Giochi, esperienze XR, companion app, configuratori |

### Native 1:1 Synced & Keyboard-Accessible Scroll (Default)
Di default lo scroll è **100% nativo e NON smooth (`smooth = false`)**:
- Legge `window.scrollY` direttamente dentro il RAF, garantendo **sincronizzazione 1:1 a zero lag** tra elementi HTML scrollabili e scena 3D sullo stesso tick.
- Non intercetta né blocca mai alcun tasto tastiera: `ArrowUp/Down`, `PageUp/Down`, `Space` / `Shift+Space`, `Home/End`, `Tab` (focus-scroll automatico sugli elementi interattivi), `Cmd+F` e ancore `#hash` funzionano al 100% in modo nativo.
- Lo smoothing esponenziale è **opt-in** (`scroll.smooth = true`) e si disattiva automaticamente quando `prefers-reduced-motion: reduce` è attivo.
- I `ScrollDomRange` vengono misurati **solo al resize / `ResizeObserver`**, mai dentro il RAF.

---

## 6. Configurazione Tipizzata, Query Flags & Dead-Stripping

- **Query Flags (`Settings.ts`)**:
  - `?debug` — carica lazy Tweakpane + abilita OrbitControls *(solo dev)*
  - `?stats` — mostra HUD FPS / CPU ms / GPU ms / draw call *(ammesso in prod)*
  - `?backend=webgl` — forza fallback WebGL2 per A/B test *(ammesso in prod)*
  - `?dpr=1` / `?scale=0.75` — override risoluzione/fill-rate *(ammesso in prod)*
  - `?skipIntro` / `?hideUi` / `?section=detail` — iterazione rapida in sviluppo *(solo dev)*
- **Prod Lock & Dead-Stripping**:
  - In produzione (`import.meta.env.PROD`), accettare solo la whitelist minima (`stats`, `backend`, `dpr`, `scale`).
  - `Tweakpane` vive in dynamic `import()` (`DebugGui.ts`) ed è esclusa dalle build di produzione (`import.meta.env.DEV`).
  - Per build ultra-pulite, si può affiancare un plugin Vite `enforce: 'pre'` che in `VITE_PROD=1` sostituisce eventuali harness di test/debug con stub vuoti.
- **Testi di errore GPU**: `new Engine({ fallbackContent: { 'device-lost': { title, message } } })` traduce o sostituisce le schermate di `FallbackOverlay`, una per causa.
- **Single Source of Truth Offline ↔ Runtime**: se un progetto usa script Node.js di baking offline, condividere un file ESM puro di costanti/layout tra baker e runtime per evitare drift di dimensioni o indici.

---

## 7. Checklist di Qualità Architetturale

- [ ] Nessun import diretto di `three` nei moduli di `core/`, `math/`, `motion/`, `input/`, `assets/`, `debug/`.
- [ ] Ogni risorsa GPU allocata ha un percorso esplicito di `dispose()`.
- [ ] Tutti gli event listener (window, pointer, ResizeObserver) vengono rimossi in `dispose()` (o via `AbortSignal`).
- [ ] `dt` sempre clampato; `resize` sempre debounced sul RAF; rendering sospeso quando la tab è nascosta o il canvas è coperto.
