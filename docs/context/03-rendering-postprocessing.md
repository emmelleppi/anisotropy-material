# 03 — Rendering & Post-Processing Pipeline (Workflow, Ordine & Decisioni)

> **Scopo di questo file:** non è una lista di effetti da accendere a caso, ma la **logica rigorosa di workflow** per progettare la pipeline di post-processing di qualsiasi progetto WebGPU (`three-webgpu`, `vgpu`, `typegpu` o WebGPU nativo): **ordine esatto, perché quell'ordine è obbligatorio, quali profili scegliere, quali effetti lavorano insieme e quali si annullano o sprecano GPU.**

---

## 1. Ordine Canonico della Pipeline (Spazio Colore & Flusso Dati)

Ogni pass vive in una fascia precisa di spazio colore. **Spostare un pass fuori dalla sua fascia introduce artefatti matematici** (ringing, banding, ghosting, aloni scuri o doppio blur).

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE A · SCENE PASS (Linear HDR · RGBA16F o RG11B10UFloat + Depth)           │
│   Output: sceneColor (HDR), depth, [MRT opzionali solo se richiesti:         │
│           normal+aoMask (RGBA8Unorm), velocity+reactive (RG16F/RGBA16F)]     │
│   * Hardware MSAA = OFF di default (antialias: false)                        │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE B · SCREEN-SPACE LIGHTING (Linear HDR, PRIMA di ottica/blur)            │
│   1. [Opz] GTAO (0.5× R8Unorm + bilateral denoise + Jimenez Multi-Bounce)    │
│   2. [Opz] SSR / SSGI (0.25× L2-cached RadianceZ -> 0.5× resolve)            │
│   * Richiedono depth + normal nitidi e non ancora sfocati da DoF/Bloom!      │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE C · OTTICA LENTE (Linear HDR, PRIMA del Tone Mapping!)                  │
│   3. [Opz] Depth of Field / Bokeh (2-pass half-res CoC-gated)                │
│   4. [Opz] Bloom (Jimenez 13-tap Karis Pyramid OPPURE 512² 2D Optical FFT)   │
│   5. [Opz] Optical Lens Flare (0.25× — riusa GRATIS l'output del Bloom!)     │
│   * In ordine rigoroso: prima DoF sfoca le luci, poi Bloom/Flare brillano    │
│     sui picchi HDR (> 1.0) e sui dischi bokeh!                               │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE D · ESPOSIZIONE, GRADING LINEARE & TONE MAPPING (HDR → Perceptual sRGB) │
│   6. [Opz] Auto-Exposure (1×1 GPU Eye Adaptation asimmetrica) + Exposure     │
│   7. Saturazione lineare → Tone Map (AgX default / ACES / Neutral) → sRGB    │
│   8. Contrasto / Brightness / Screen Tint                                    │
│   * Eseguire il Tone Map PRIMA dell'AA evita ringing sui picchi HDR > 1.0!   │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE E · ANTI-ALIASING (Spazio Percettivo RGBA8Unorm · UNO SOLO ATTIVO!)     │
│   9. Scegli UNO tra:                                                         │
│      - SMAA 1x (default statico/pulito, no jitter)                           │
│      - Custom TRAA ping-pong (se servono sub-pixel stabili / jitter / DoF)   │
│      - FXAA Lottes (fallback ultra-leggero 1-pass per mobile low-tier)       │
│      - Off (solo se MSAA esplicitamente richiesto su forward puro)           │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ FASE F · MASTERING FINALE (Fuso in 1 SOLO shader sullo swapchain 8-bit!)     │
│  10. [Opz] CAS-lite Sharpening clamped (solo dopo TRAA o FXAA, MAI prima!)   │
│  11. [Opz] Radial Chromatic Aberration (micro-shift R/B sui bordi)           │
│  12. Vignetta ellittica aspect-corrected                                     │
│  13. [Opz] Film Grain PCG32 triangular-PDF (mascherato sui mezzitoni)        │
│  14. TPDF IGN Dithering 1/255 — SEMPRE ULTIMA OPERAZIONE prima dell'8-bit!   │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Le 7 Leggi del "Perché Questo Ordine" (Errori da Non Fare Mai)

1. **Mai GTAO o SSR dopo DoF/Bloom**: GTAO e SSR ricostruiscono geometria dal depth buffer full-res; applicarli dopo blur o bloom crea aloni scuri attorno agli oggetti sfocati e spegne l'emissivo.
2. **Mai Bloom/Flare dopo il Tone Mapping**: il tone mapper schiaccia tutto in `[0, 1]`. Se calcoli il bloom dopo AgX, perdi la distinzione tra un muro bianco (`0.95`) e una luce emissiva (`8.0`) e il glow clippa a bianco piatto.
3. **Mai DoF dopo il Bloom**: un punto luminoso fuori fuoco deve diventare prima un disco bokeh morbido e poi generare bloom/flare coerenti, non un disco netto sopra un alone piccolo.
4. **Mai AA (SMAA/FXAA/TRAA percettivo) su HDR non compresso**: su picchi `10.0` adiacenti a `0.0`, il filtro AA produce bordi scuri o firefly. Applicare Tone Mapping + sRGB prima dell'AA (oppure, se fai TAA in HDR, comprimere con Karis `c/(1+luma)` e applicare `ditherULP` su `rg11b10ufloat`).
5. **Mai Sharpening (CAS) prima dell'AA**: amplifica le seghettature e i pixel singoli prima che l'AA li pulisca. CAS-lite va **dopo TRAA o FXAA** per recuperare la micro-nitidezza persa.
6. **Mai Film Grain o Dithering prima dell'AA**: TAA/TRAA e SMAA interpretano grain e dither come rumore/bordi da eliminare — risultato: li sfocano via e sporcano la history temporale. **Dither 1/255 è sempre l'ultima riga prima del `return` finale.**
7. **Mai Lens Flare da una texture tagliata al bordo `[0, 1]`**: i ghost con `|k| < 1` proiettano i bordi della sorgente dentro il frame → se non conservi il margine zero-padded della sfocatura ottieni tagli rettangolari a 90° (vedi §6.5).

---

## 3. Albero Decisionale: Quale Profilo Usare (Non Accendere Tutto!)

**Regola d'oro:** parti sempre dal **profilo più leggero** che serve al concept. Ogni pass spento deve avere **0 RT allocati e 0 codice shader compilato**.

### Profilo 1 — Minimal / Showcase Prodotto / Widget (`60–120 fps` desktop & mobile)
*Quando usarlo:* hero singolo, configuratore, studio/showcase materiale (es. SSS/thickness/metalli), widget embeddabile, scene con luci controllate e AO già baked in Forge.
- **Pass attivi:** `Scene HDR` → `[Bloom Pyramid leggero, opzionale]` → `Exposure + AgX + sRGB` → `SMAA` (o `FXAA Lottes` su mobile) → `Vignette + TPDF Dither`.
- **Cosa NON serve:** niente TRAA (no MRT velocity), niente GTAO (usa AO baked da Forge!), niente Bokeh, niente SSR, niente Lens Flare.
- **Budget:** 1–2 pass fullscreen extra oltre alla scena.

### Profilo 2 — Cinematic Hero / Fotorealistico con Ottica (Desktop WebGPU)
*Quando usarlo:* scene cinematografiche con profondità di campo, alte luci emissive intense, micro-geometrie fini o particelle ad alta densità.
- **Pass attivi:** `Scene HDR + MRT(velocity, [normal])` → `[GTAO 0.5×]` → `[Bokeh 2-pass]` → `2D Optical FFT Bloom (512²)` → `[Lens Flare 0.25× su FFT padded]` → `Exposure + AgX + sRGB` → `Custom TRAA` → `CAS-lite Sharpen + Vignette + [Grain] + TPDF Dither`.
- **Perché funziona bene:** TRAA ammortizza temporalmente il noise di GTAO (2 slice invece di 3) e Bokeh (20 tap invece di 28); Lens Flare riusa gratis il buffer zero-padded della FFT!

### Profilo 3 — Ambienti Complessi / Acqua / Superfici Lucide Estese
*Quando usarlo:* terreni/diorami, pavimenti bagnati, oceani, scene multi-oggetto con riflessioni dinamiche.
- **Pass attivi:** come Profilo 2 + `0.25× RadianceZ SSR/SSGI` (tra GTAO e Bokeh) + `1×1 Eye Adaptation` + flow-augmented motion vectors e **reactivity mask** in TRAA.
- **Attenzione TBDR:** fare `copyFramebufferToTexture(color/depth)` *prima* del pass trasparenti/acqua per non spezzare il render pass su Apple Silicon / mobile.

### Profilo 4 — Mobile / Low Tier (`1.0 MP` cap, `60 fps` fissi)
*Quando usarlo:* fallback automatico su `capabilities.isMobile` o tier `low`.
- **Pass attivi:** `Scene HDR` → `[Jimenez Pyramid Bloom]` → `Exposure + AgX + sRGB` → `FXAA Lottes` (o `SMAA`) → `Vignette + TPDF Dither`.
- **Disattivare sempre su mobile:** 2D FFT Bloom (torna a Pyramid), GTAO, SSR, Bokeh (o scendere a 1/4 res con 8 tap).

---

## 4. Matrice di Dipendenze, Sinergie e Combinazioni da Evitare

| Combinazione | Stato | Motivo pratico |
|---|---|---|
| **SMAA + TRAA** / **FXAA + SMAA** / **MSAA + SMAA** | **VIETATO** | Mutuamente esclusivi: raddoppiano il costo e degradano la nitidezza. Scegli **1 solo AA**. |
| **Hardware MSAA (`antialias: true`) + Post Stack** | **EVITARE** | 4× VRAM/bandwidth, forza MSAA resolve prima di ogni effetto screen-space e non risolve il specular aliasing. Usa `antialias: false` di default; MSAA solo se esplicitamente richiesto su forward puro senza post. |
| **TRAA + GTAO / Bokeh** | **OTTIMA SINERGIA** | Il jitter temporale di TRAA permette di tagliare i tap di GTAO (`3 → 2` slice) e Bokeh (`28 → 20` tap) a parità di pulizia visiva. |
| **TRAA / FXAA + CAS-lite Sharpen** | **CONSIGLIATO** | CAS-lite clamped (`0.15..0.35`) recupera la nitidezza persa dal filtro AA senza creare aloni. **Inutile con SMAA o AA Off.** |
| **2D FFT Bloom + Optical Lens Flare** | **OTTIMA SINERGIA** | Lens Flare campiona direttamente il buffer `512²` zero-padded della FFT: **0 high-pass extra** e **zero tagli rettangolari** sui bordi! |
| **Bloom Pyramid + Bloom 2D FFT** | **VIETATO** | Scegli l'uno o l'altro: Pyramid per leggerezza/mobile, FFT per starburst ottico + anamorphic streak su WebGPU desktop. |
| **GTAO + Mesh con AO baked in Forge (`_pack0.w`)** | **ATTENZIONE** | Rischio doppio scurimento nelle pieghe! Se il soggetto principale ha AO + 6-axis shadow baked, spesso GTAO non serve (o va mascherato con `aoMask = 0` sulle parti baked/emissive e usato solo per contatto col terreno). |
| **Bokeh Depth Compression + Camera Motion Blur** | **ATTENZIONE** | Se comprimi `clip.z` di un oggetto per tenerlo a fuoco nel DoF, la sua depth è sintetica: attenua il motion blur da depth su quell'intervallo o usa MRT velocity. |
| **Auto-enable pass mid-scroll** | **EVITARE IN PROD** | Dichiarare sempre i pass strutturali (`gtao`, `bokeh`, `lensFlare`, `aaMode`, `bloomMode`) in `init()` e scaldarli nel `TaskQueue`, così lo scroll anima solo gli uniform (`intensity`/`aperture`) senza mai ricostruire pipeline a metà navigazione. |

---

## 5. `PostProfile` Dichiarativo & Gestione Dinamica Risorse

- **`PostProfile` blendabile (`PostProfile.ts`)**: ogni scena/sezione dichiara un `PostProfile` parziale; in `preUpdate()` si resetta a `defaultPostProfile` e si blenda con `blendPostProfile(profile, weight)` a zero allocazioni.
- **Pass opzionali (`lensFlare`, `bokeh`, `gtao`)**: `auto` (default) accende il pass la prima volta che il profilo ne alza l'intensità da zero, poi lo lascia acceso per non ricostruire il grafo durante lo scroll. `on` e `off` hanno sempre la precedenza e non toccano i valori: su mobile `backend.setPostFlags({ gtao: 'off' })` elimina davvero il costo. Da spento il pass non alloca nulla.
- **Preset del look (`LookPreset.ts`, solo dev)**: JSON con `version`, profilo, modalità dei pass e controlli delle scene registrati in `gui.sceneLooks.<id>`. AA, risoluzione e viste di debug restano fuori perché riguardano le prestazioni. Un parametro nuovo richiede solo il suo intervallo in `PROFILE_RANGES`; se rinomini o elimini una chiave alza `LOOK_PRESET_VERSION` e converti i file precedenti. Le cartelle della GUI seguono l'ordine dei pass in `PostStack`: aggiornale insieme. Verifica con `pnpm check:look`.
- **Dynamic MRT**: alloca `normal` (`RGBA8Unorm`: `viewN.xy*0.5+0.5, viewN.z, aoMask`) **solo** se GTAO/SSR/debugView-normal sono attivi; alloca `velocity` **solo** se TRAA/debugView-velocity sono attivi.
- **Target Shrinking & Zero-Cost Disabled Passes**: i pass disattivati non allocano RT (o li riducono a `1×1`) e non entrano nel grafo compilato.
- **`RG11B10UFloat` HDR**: su WebGPU con feature `'rg11b10ufloat-renderable'`, usa **`THREE.RGBFormat` + `THREE.UnsignedInt101111Type`** (4 B/px, −50% bandwidth rispetto a `RGBA16F`) sui target HDR opachi senza alpha (Bloom, Lens Flare). *Attenzione:* su ping-pong TAA in `rg11b10ufloat`, applicare **`ditherULPNode`** per cancellare lo scurimento da troncamento HW verso zero.

---

## 6. Reference Tecnica dei Singoli Pass Custom (Implementazione)

### 6.1 Anti-Aliasing (`SMAA`, `CustomTraaNode`, `FXAA Lottes`)
- **SMAA 1x (`aaMode: 'smaa'`, default)**: 3-pass morfologico su sRGB post-tonemapping; nessuna history, nessun ghosting, zero jitter camera.
- **Sfondo**: impostalo con `scene.background`, mai con `renderer.setClearColor`. `SMAANode` azzera lo stato del renderer mentre ridisegna la scena, quindi con SMAA il clear color diventerebbe nero e cambierebbe da una modalità AA all'altra. Per lo stesso motivo un canvas trasparente (`alpha: true`) non è compatibile con SMAA.
- **Custom Zero-Copy Ping-Pong TRAA (`traa.ts`, `aaMode: 'taa'`)**: sostituisce `TRAANode` stock (eliminando `2× copyTextureToTexture` + history depth = −45 MB VRAM). Usa 8-sample Halton(2, 3) jitter, 5-tap closest-depth velocity dilation (0 `mat4`), 5-tap YCoCg variance clipping (`gamma` dinamico con velocità), anti-flicker luma e supporto **reactivity mask** (es. `0.5` su schermi video/acqua/particelle) + flow-augmented motion vectors.
  - **History Catmull-Rom a 5 letture**: il filtro bilineare sfoca un po' di più a ogni frame in movimento. Contro un riferimento 4×4 l'errore a 0,3 px/frame scende da 2,6 a 1,5. History a 16 bit e clipping lungo la retta sono stati provati e scartati: nessun guadagno, più tremolio.
  - **Vettori di movimento corretti**: la velocità esclude il jitter (`velocity.setProjectionMatrix`), e i vertici animati nello shader devono dichiarare la posizione del frame precedente con `animatedPositionNode(current, previous)`, per esempio valutando la stessa onda con `backend.uPreviousTime`. `?debugView=velocity&fixTime=2.5` deve essere nero. `pnpm check:temporal` misura tremolio e scie.
- **Custom FXAA 3.11 Console Lottes (`fxaa.ts`, `aaMode: 'fxaa'`)**: 1 pass senza LUT (~5–9 fetch), early-out su zone piatte (`lumaRange < max(0.05, 0.125 * lumaMax)`), ideale per fallback mobile.

### 6.2 Bloom (`bloom.ts` vs `fftBloom.ts`)
- **Jimenez 13-tap Karis Pyramid (`bloom.ts`, `bloomMode: 'pyramid'`, default)**: 5 downsample (prefilter Karis `1/(1+luma)` su 5 quad anti-firefly) + 4 upsample 9-tap tent controllati da `bloomRadius`, target `RG11B10UFloat` (`RGBFormat`).
- **512×512 2D Optical FFT in 12 KB SRAM (`fftBloom.ts`, `bloomMode: 'fft'`)**: 3 compute dispatch (`rowForward` → `colConvInv` in SRAM → `rowInverse`), zero-padding 64 px (`384×384` attivo in `512×512`), simmetria real-even `Im(K) ≡ 0` + packing `f16` (−72% VRAM), Airy core + starburst 6 lame + corona + streak anamorfico. *(Fallback automatico a `'pyramid'` su WebGL2.)*
  - Ogni cella della griglia copre fino a 7×4 pixel, quindi il prefiltro media 4×4 campioni: con uno solo un punto luminoso in movimento sparisce e ricompare.
  - La forza del bloom si applica in composizione. A 0 non resta alcun residuo e, se il flare è spento, la convoluzione non gira.

### 6.3 Depth of Field (`bokeh.ts`)
- **2 pass half-res**: `DoF.Pre` (HDR + signed CoC `[-1..+1]`) → `DoF.Bokeh` (8 sondaggi ruotati per lo sfocato in primo piano, early-out `effCoc <= 0.015`, disco di Vogel adattivo: 8 tap su blur leggero, 20 con TRAA / 28 statico su blur ampio, gating fisico near/far CoC).
- **Composizione a piena risoluzione**: il blur si applica solo dove serve, con il CoC del singolo pixel; la zona a fuoco resta l'immagine originale. Il pass riceve il colore già occluso da GTAO.
- **Limite noto**: il bloom legge la scena nitida, non quella sfocata. I dischi bokeh molto luminosi non generano un alone proprio.
- **Auto-Focus su Null 3D**: proietta il target 3D sul forward camera ogni frame per guidare `bokehFocusDistance`.
- **Depth Compression Trick**: comprimere `clip.z` attorno al piano di fuoco NDC per mantenere sempre nitido un soggetto hero ravvicinato.

### 6.4 GTAO (`gtao.ts`) & SSR/SSGI
- **0-Mat4 / 0-Acos `R8Unorm` GTAO (`0.5×`)**: early-out su cielo (`depth >= 0.9999`) e emissivo (`aoMask <= 0.01`), view-pos via 3 FMA scalari (`tanHalfFovX/Y`), 2 slice con TRAA (3 senza) + 4-tap Vogel bilateral depth-aware denoise + **Jimenez 2016 Multi-Bounce Colored AO (`multiBounceAONode`)**.
  - **Due regole per non scurire le superfici libere**: la V della texture punta in basso e la Y della vista in alto; la depth letta senza interpolazione vale per il **centro del texel**. Un pavimento vuoto deve dare AO = 1 a ogni angolo.
  - Il multi-bounce si aspetta un albedo `0..1`: con radianza HDR va limitato, altrimenti schiarisce.
- **L2-Cache-Resident `0.25×` `RadianceZ` SSR/SSGI** *(opzionale su scene lucide/acqua)*: pre-filtra radianza + `viewZ` lineare in `~2.8 MB` L2-resident → SSR+SSGI fa 5 soli fetch L2-cached (3 glossy + 2 diffuse).
  - Il template non lo include. Regole, prova e costo in [`screen-traced-light.md`](../techniques/screen-traced-light.md).

### 6.5 Optical Lens Flare senza Tagli Rettangolari (`lensFlare.ts`)
- **Causa del difetto rettangolare:** ogni ghost con scala `|k| < 1` proietta i bordi della sorgente `J` dentro il fotogramma (`u = 0.5 + (uv - 0.5) / k`). Se `J` viene tagliata al rettangolo `[0, 1]` o mascherata con `smoothstep(0, 0.03, edge)`, una luce forte vicino al bordo genera ghost con lati diritti / angoli a 90°; senza maschera con `ClampToEdge` sul bordo luminoso genera invece una striscia.
- **Soglia e dispersione**: la soglia usa il canale più luminoso, altrimenti la tinta cambia; la dispersione è proporzionale alla distanza dal centro, altrimenti i riflessi ingranditi si separano in macchie rosse, verdi e blu. Il flare legge il bloom **prima** della sua forza: i due si regolano separatamente, ma condividono `bloomThreshold`.
- **Correzione strutturale (già applicata in `lensFlare.ts` con `fftBloom.ts`):**
  - Conservare la sfocatura anche nel margine zero-padded esterno `P = ceil(Rmax * h) + 1`, `W = w + 2P`, `H = h + 2P` (senza replicare i bordi in ingresso, così solo il perimetro esterno resta nero).
  - Nel pass ghost, lasciare `u` libera di uscire da `[0, 1]`, rimappare in coordinate estese `uvExt = 0.5 + (u - 0.5) * vec2(w/W, h/H)` (con `ClampToEdge` sulla texture estesa ormai nera al bordo) ed eliminare la maschera rettangolare!
- **Regression test oggettivo sui 4 bordi:** iniettare 4 punti HDR (`3×3` texel) al centro di ciascun lato, isolare 1 ghost (`k = -0.42`, halo/CA = 0) e verificare lungo la normale uscente dal vecchio taglio `C`: `C > 0.001`, campioni a `±0.45 r` entrambi `> 0.8 C`, campione a `+1.4 r` `< 0.01 C`.

### 6.6 Mastering Pass & Altri Pass Opzionali (`mastering.ts`)
- **Pre-AA (`createPreAATonemapNode`)**: exposure → linear saturation → **AgX Rec.2020** (default) / **ACES** / **Khronos Neutral** → linear-to-sRGB → contrast/brightness/tint.
- **Post-AA (`createFinalMasteringNode`)**: fuso direttamente sull'output finale (0 FBO extra): CAS-lite clamped → radial CA → vignetta ellittica → film grain PCG32 luma-masked (`4·L·(1-L)`) → **TPDF IGN Dither 1/255**.
- **Altri pass attivabili al bisogno**: `1×1` GPU Temporal Eye Adaptation (letto nel vertex shader `vExposure`), `8×8` tiled glint culling, AMD FSR 1.0 (`EASU` + `RCAS` quando `renderScale < 1`), Camera Motion Blur (chiamare `syncCamera()` sui cut), mid-pass spiral blur / `Mipmapper` 1.5× per rifrazioni.
- **Valutate e non adottate**:
  - *Dithering blue noise*: chiede una texture in più. Il TPDF con IGN basta a togliere le bande a 8 bit.
  - *Ricostruzione B-spline del bloom FFT*: quattro letture filtrate al posto di una. Aiuta quando il nucleo è più stretto di circa due celle della griglia; il beneficio nel template non è stato misurato.
  - *Glare a raggi dell'apertura*: scelta estetica, da aggiungere nel progetto che la richiede.
  - *Protezione del soggetto nel bokeh*: richiede un ID per oggetto. L'auto-focus su un oggetto nullo copre il caso comune.

---

## 7. Mappatura sui Diversi Backend (`three-webgpu` vs `vgpu` / WebGPU Nativo)

La logica delle Fasi A → F è **identica su qualunque backend**; cambia solo chi orchestra i pass:

| Fase | In `three-webgpu` (`PostStack.ts`) | In `vgpu` / `typegpu` / WebGPU Nativo |
|---|---|---|
| **Orchestratore** | `THREE.RenderPipeline` + `PostStack` dinamico (solo i pass attivi vengono allocati/compilati) | Un solo `frame(gpu, (f) => { ... })` / `GPUCommandEncoder` per frame con pass espliciti |
| **Profilo 1 (Minimal)** | `pass()` → `[bloom.ts]` → `mastering.ts` → `smaa()` | `scenePass (rgba16float + depth24plus)` → `[bloom compute/pass]` → **`present.wgsl`** fuso (exposure + AgX + sRGB + FXAA/SMAA + vignette + TPDF IGN dither) |
| **Profilo 2/3 (Full)** | `PostStack.setFlags({ aaMode: 'taa', bloomMode: 'fft', ... })` | 1 pass `scene` (MRT) → compute `gtao`/`fftBloom` → pass `bokeh`/`flare` → pass `preAA` → ping-pong `traa` → `present.wgsl` finale |
| **Debug Buffer Inspector** | `debugView: 'final' \| 'depth' \| 'bloom' \| 'flare' \| 'gtao' \| 'normal' \| 'velocity'` | Uniform `uDebugView` (o pipeline swap) nel `present.wgsl` per ispezionare ogni buffer intermedio |
| **Regola Zero-Split** | Non forzare `setRenderTarget` mid-pass; usare `rtt()` / `pass()` | Non spezzare il render pass opaco; eseguire `copyTextureToTexture` solo tra un pass e il successivo |
