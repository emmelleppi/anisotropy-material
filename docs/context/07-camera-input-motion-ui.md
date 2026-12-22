# 07 — Camera Rig, Input, Motion Kit & DOM-Synced 3D UI

## 1. Motion & Math Kit (Zero Dipendenze, Zero Allocazioni)

### 1.1 `SecondOrderDynamics` (Spring-Damper Analitico)
Implementato in `src/engine/motion/SecondOrderDynamics.ts`:
- Modellazione fisicamente intuitiva a 3 parametri (formulazione t3ssel8r):
  - **`f` (frequency, Hz)**: velocità di risposta.
  - **`z` (damping, ζ)**: `0` oscillazione infinita, `0 < z < 1` overshoot elastico, `z = 1` critico, `z > 1` lento senza overshoot.
  - **`r` (initial response)**: `0` parte morbido, `1` reazione immediata, `> 1` anticipazione/overshoot, `< 0` anticipazione inversa.
- **Modalità Pole-Zero Robust Stable**: stabilità incondizionata a qualsiasi framerate (`30Hz` → `120Hz` → `240Hz`) senza esplosioni numeriche e con zero allocazioni.

### 1.2 `BrownianMotion` (Handheld Camera & Joint Shake)
Implementato in `src/engine/motion/BrownianMotion.ts` (porting Klak):
- 6 canali indipendenti (XYZ posizione + XYZ rotazione) di noise 1D FBM a 3 ottave su LUT da 256 valori.
- Produce micro-movimenti organici da camera a mano o respiro vitale su oggetti/articolazioni a costo CPU irrisorio.

### 1.3 `math.ts`, `ease.ts` & `Tween.ts`
- **Utility GLSL-style in TS**: `clamp`, `saturate`, `mix`, `cMix`, `unMix`, `cUnMix`, `smoothstep`, `fit(v, inMin, inMax, outMin, outMax, easeFn?)`, `unClampedFit`, `loop`, `fract`, `powerTwoCeiling`, `powerTwoFloor`, `normalizeAngle`, `closestAngleTo`, `expDecay`.
- **PRNG Deterministico**: `getSeedRandomFn(seedStr)` basato su hash 4-lane + **`sfc32`** per layout procedurali riproducibili.
- **Cubic Bézier**: solver Newton-Raphson + fallback bisezione (`cubicBezier(x1, y1, x2, y2)`, es. `expoSoftOut`).
- **`TweenManager`**: micro-motore di tweening aggiornato dentro il RAF principale (`tweens.update(dt)`), eliminando librerie pesanti quando servono solo transizioni leggere.

### 1.4 Libreria Interna di Animazioni UI & Testo (`Motion`, `Timeline`, `SplitText`, `TextReveal`)
Ispirata ai motori editoriali ultra-puliti (zero dipendenze, ~3 KB gzip, sincronizzata al 100% col RAF principale di `Engine` e con `?fixTime`):

- **`Motion` (`src/engine/motion/Motion.ts`)** — istanziata via `engine.motion.create(...)`:
  - **Interrompibile mid-flight**: su `reverse()` o nuovo `play()` riparte dal valore live `curr` con durata residua proporzionale (zero salti su hover/out rapidi).
  - **4 target**: GPU-only DOM (`x`, `y`, `scale`, `rotate`, `opacity` in un singolo `translate3d` arrotondato per evitare jitter sui font), **SVG path/polygon morph** (`svgMorph`), **SVG stroke drawing** (`svgLine`), e callback generica `onUpdate(prog, eased)` per uniform 3D.
  - **`seek(0..1)` deterministico** (scrubbabile 1:1 con `ScrollManager`), `Promise` di completamento e supporto automatico a `prefers-reduced-motion`.
- **Scale Easing `EASES` (`src/engine/math/ease.ts`)**: `i1..i6`, `o1..o6`, `io1..io6` (`1`=sine … `6`=expo) + tuple `cubicBezier` `[x1, y1, x2, y2]`.
  - *Ritmo editoriale di riferimento*: **enter lento e netto (`0.9–1.4s`, `'o5'`/`'o6'`)**, **exit rapido e deciso (`0.35–0.5s`, `'o4'`/`'o5'`)**.
- **`Timeline` (`src/engine/motion/Timeline.ts`)**: accumulo offset relativi (`tl.add(opts, relativeDelay)`), `play()`, `reverse()`, `pause()`, `seek(0..1)`.
- **`splitText` (`src/engine/motion/SplitText.ts`) + `TextReveal` (`src/engine/motion/TextReveal.ts`)**:
  - Spezza testi in `lines`, `words` o `chars` con maschere `.ui-mask > .ui-mask__inner`, **100% accessibile a screen reader** (`aria-label` sul contenitore + `aria-hidden="true"` sui nodi visivi) e `revert()` pulito per il resize.
  - Finestra stagger normalizzata (stessa durata percettiva per ogni riga/lettera), ordine `random` opzionale, **reversal intelligente mid-flight** (se fai `hide()` quando il reveal è < 30%, rientra verso `from` invece di attraversare lo schermo) e fallback opacity-only con `prefers-reduced-motion`.
- **Quando passare a GSAP**: per siti editoriali con coreografie molto articolate (`Flip`, `MorphSVG`, decine di timeline annidate), si può scegliere `gsap` in Fase 1 (`Stack & Look Lock` in `docs/PROJECT_SPEC.md`) al posto o a fianco della micro-libreria interna.

---

## 2. Camera Rig Componibile (`CameraRig`)

Implementato in `src/engine/backends/three-webgpu/CameraRig.ts`, stratifica i contributi in ordine pulito:

1. **Base Pose**: posizione + target (`lookAt`) oppure traccia camera animata da glTF/GLB (`lerp` posizione, `slerp` quaternione, `lerp` lunghezza focale).
2. **Horizontal-FOV Preservation su Portrait Mobile**: quando `aspect < 1`, adatta automaticamente il FOV verticale (clampato es. `36°..72°`) per preservare l'inquadratura orizzontale della scena senza tagliare i soggetti laterali.
3. **Dolly Zoom Compensato**: quando il FOV cambia dinamicamente, compensa la distanza `Z` con `d' = d * tan(fov0/2) / tan(fov1/2)` mantenendo costante la scala del soggetto a schermo.
4. **Mouse Parallax Orbit**: ruota attorno al `target` usando l'input filtrato da `SecondOrderDynamics` (`input.smooth`).
5. **High-Pass Relative Quaternion Gyroscope (Mobile)**: sia `_targetQuat` che `_baseQuat` inseguono `DeviceOrientation` con slerp; applicando `invert(_baseQuat) * _targetQuat` il dispositivo produce parallax reattivo che **si ricentra naturalmente** qualunque sia la postura (richiede `requestPermission()` su primo tap per iOS 13+ e HTTPS locale).
6. **Brownian Handheld Shake**: aggiunto in spazio locale camera; se si vuole mantenere `OrbitControls` sempre attivo insieme al respiro, applicare il respiro come **delta rispetto al frame precedente (`curr - prev`)** per evitare drift.
7. **Debug `OrbitControls` Override**: attivato con `?debug`.
8. **Pixel-Matched 2.5D Camera**: con `z = height / (2 * tan(fov/2))`, `1 unità mondo == 1 pixel di design`, permettendo di mappare coordinate Figma/After Effects direttamente in 3D.

---

## 3. Input Unificato (`InputManager`)

Implementato in `src/engine/input/InputManager.ts`:
- Unifica pointer/mouse/touch/wheel in coordinate NDC `[-1, 1]` e pixel viewport.
- Normalizza la rotella cross-browser (`deltaMode` pixel/line/page clampato a `[-200, 200]`).
- Espone stream filtrati tramite `SecondOrderDynamics` (`smooth`, `slowSmooth`).
- Rilevamento click affidabile (`distance < 40px && elapsed < 300ms`) + `Signal` tipizzati con supporto `AbortSignal`.
- `postUpdate()` a fine frame azzera i delta one-shot (`wheelDelta`, `justClicked`).

---

## 4. Integrazione DOM ↔ 3D, Video & Audio

- **UI-in-3D interna (`BmFontLayout`, `MsdfText`, `SdfPanel`)**:
  - **Zero librerie esterne** (no `troika-three-text`, no `three-mesh-ui`, no `@pmndrs/uikit`): tutto in puro **`THREE.NodeMaterial` TSL**!
  - `src/engine/ui/BmFontLayout.ts` (backend-agnostic): legge JSON BMFont (`msdf-bmfont-xml` / `msdf-atlas-gen`), word-wrap, kerning, tracking, align e produce buffer flat con `aGlyphIndex` / `aLineIndex` / `aGlyphRatio` riutilizzabili su qualsiasi backend GPU.
  - `src/engine/backends/three-webgpu/ui3d/MsdfText.ts`: **1 draw call** per blocco di testo, `median(r,g,b) - 0.5` + `fwidth` screen-space AA, stroke/outline, HDR emissive e `uReveal` stagger per glifo.
  - `src/engine/backends/three-webgpu/ui3d/SdfPanel.ts`: rettangoli/pillole 3D `sdRoundedBox` + bordo AA `fwidth` + resize live senza ricostruire geometria.
  - *Regola:* per testi lunghi, form, SEO o multilingua/CJK usare sempre HTML nativo sopra il canvas (sincronizzato con `ScrollManager` / `DomRectSync` e animato con `SplitText` + `TextReveal`).
- **Scissor-Clipped 3D Portals**: `setScissor` + `setViewOffset` su mesh/scene ancorate a card DOM (`DomRectSync`).
- **Canvas-to-GPU Typography**: specchia testo HTML/CSS su un `<canvas>` 2D offscreen delle esatte dimensioni del box DOM, lo carica in texture e lo composita *prima* dei pass di distorsione/post-processing così shader fluidi o glitch deformano nativamente la tipografia.
- **Promise-Safe Video in RAF (`RafVideo`)**: macchina a stati attorno a `HTMLVideoElement.play()`/`pause()` per prevenire errori `AbortError` quando lo scroll attiva/disattiva rapidamente i video.
- **Event-Driven Video Texture Updates**: usare `HTMLVideoElement.requestVideoFrameCallback` per aggiornare envmap/light-atlas/post-pass video **solo quando arriva un nuovo frame video** (24/30 fps invece di 60/120 Hz!).
- **Attivazione Audio**: di default `AudioManager` si sblocca al primo gesto. Con un pulsante dedicato usa `new Engine({ autoUnlockAudio: false })` e chiama `engine.audio.unlock()` direttamente nel click, prima di ogni `await`. Per loop senza scatti passa `loopStart` / `loopEnd` a `play()`, così il padding del codec resta fuori dal ciclo; `fadeInSec` evita i click iniziali.
- **Zero-Asset Spatial Audio**: per riverbero spaziale senza file audio pesanti, sintetizzare proceduralmente una Impulse Response stereo (early reflections + coda diffusa filtrata) in un `ConvolverNode` Web Audio.
