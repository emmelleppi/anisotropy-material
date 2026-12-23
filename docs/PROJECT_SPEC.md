# PROJECT_SPEC — Cymbal Configurator

## Stack & Look Lock

| Chiave | Valore |
|---|---|
| `backend` | `three-webgpu` (Three.js 0.187 `WebGPURenderer`, fallback WebGL2 automatico) |
| `shaderLanguage` | TSL (`three/tsl`), solo `THREE.NodeMaterial` custom; nessun materiale PBR né `THREE.Light` |
| `assetFormat` | Geometria di rivoluzione e martellatura generate a runtime. PNG in `public/textures/`: `studio-env.png` (Cycles, `pnpm bake:env`), `lathe.png`, `metal-detail.png` e `wear.png` (Blender, `pnpm bake:maps`), `felt.png` e `prints.png` (Baku, `pnpm bake:felt` e `pnpm bake:prints`), più il blue noise del `PostStack`. Nessun asset del vecchio progetto. `public/models/stand.glb` (`pnpm bake:stand`): senza materiali, compresso con gltfpack (Meshopt e quantizzazione, 374 KiB), parte e occlusione nel colore di vertice. `src/scenes/cymbal/studioIrradiance.ts` è generato da `pnpm bake:env` |
| `colorPipeline` | HDR lineare → `PostStack` (bloom pyramid, Khronos PBR Neutral, SMAA) → sRGB. Neutral e non AgX perché conserva la tinta della lega nelle alte luci |
| `allowedDependencies` | runtime: `three`. Dev: `tweakpane`, `vite`, `typescript`, `@biomejs/biome`. Ogni altra dipendenza va approvata |
| `goldenCheckUrl` | `/?fixTime=2.5&hideUi&dpr=1` (`pnpm golden`) |

Valori estetici approvati: `src/scenes/sceneConfig.ts`. Non si toccano durante refactor tecnici.

## Stato

- [x] **Fase 0 — Migrazione**: rimossi React/r3f/drei/leva/postprocessing/mikktspace/glslify; progetto riallineato al template; shader GLSL portato in TSL (`src/scenes/cymbalMaterial.ts`).
- [x] **Fase 1 — Modello dati e geometria parametrica**: `src/configurator/` (spec, catalogo, profilo, stato in URL, store) e `src/scenes/cymbal/geometry.ts`. Controlli di forma sotto `?debug`; il materiale è ancora quello ereditato.
- [x] **Fase 2 — Materiale "da fabbrica"**: lega, martellatura, tornitura e finitura guidano un `NodeMaterial` con mappe di dettaglio (`src/scenes/cymbal/material.ts`, `hammerBake.ts`, `src/configurator/hammering.ts`, `surface.ts`). Rimandati: finitura dual come preset, velatura colorata, lacca trasparente, iridescenza da diffrazione, area light LTC.
- [ ] **Fase 3 — UI del configuratore** (in corso): prima versione semplice in `src/ui/ConfiguratorPanel.ts`, con controlli HTML nativi nell'ordine di fabbrica, viste, audio on/off, copia link e reset. Il piatto viene ricentrato nell'area lasciata libera dal pannello (`CymbalScene.setFrameShift`). Mancano: direzione visiva, preset, transizioni di camera, anteprime delle opzioni, testi in italiano.
- [ ] Fase 4 — Contesto ed extra. Asta modellata in Blender da `scripts/assets/build_stand.py`: filettatura elicoidale M8, farfalla con alette sagomate, feltri, snodo dentato, collari, doppie gambe in lamiera con perni e piedini rigati. `top` e `seat` seguono il foro e il tubo entra in `base`. L'asta resta ferma mentre il piatto oscilla. `mount.ts` combina l'occlusione per vertice con la luce diffusa dello studio (`studioIrradiance`) e i riflessi del cromo. `floor.ts` disegna assi satinate, ombre analitiche di piatto, asta e gambe, riflesso del piatto e giunti sfocati. Mancano: hi-hat a coppia, fori, rivetti, marcature.
- [x] **Fase 5 — Suono**: tocco o click sul piatto = colpo su campana, arco o bordo, sintetizzato dalla stessa spec (`src/configurator/acoustics.ts`, `src/audio/`). Il colpo o la riattivazione del suono richiedono la sessione `playback` se disponibile e sbloccano Web Audio sul gesto, con un secondo tentativo a `touchend`. La riproduzione attende lo stato `running`; i colpi in ritardo di oltre 700 ms vengono scartati. `pnpm check:strike` verifica anche il segnale sul master dopo il primo tocco e dopo una sospensione. Rimandati: forza del colpo variabile, glissando iniziale, fori, hi-hat chiuso, regolazione del volume. Restano da verificare la resa a orecchio e l'uscita su un iPhone fisico.
- [ ] Fase 6 — Hardening e rilascio

## Idea guida

Il configuratore attuale espone parametri di shader (roughness, anisotropia, repeat). Un configuratore vero espone **scelte di fabbricazione**: l'utente decide come viene costruito il piatto, e aspetto, peso e suono ne derivano. Ogni controllo corrisponde a un passo reale della lavorazione:

```text
lega → fusione/laminazione → campana → forma (profilo) → martellatura → tornitura → finitura → marcatura
```

La ricerca (fonti in fondo) dice che non esiste oggi un configuratore di piatti con anteprima 3D in tempo reale: Sabian Custom Shop (ora non disponibile) e TRX avevano solo moduli a passi senza 3D.

## Architettura

```text
src/configurator/        puro TypeScript, zero import di three (testabile con node --test)
  CymbalSpec.ts          il modello dati: tutte le scelte dell'utente
  catalog.ts             leghe, tipi, classi di peso, preset
  profile.ts             spec → forma fisica (profilo, spessori, massa) e sezione da rivoluzionare
  ConfiguratorStore.ts   stato corrente + Signal di cambiamento
  urlState.ts            spec ⇄ query string compatta (link condivisibile)
  hammering.ts           seed + parametri → lista di colpi (posizione, raggio, profondità, ellisse)
  surface.ts             spec → parametri del materiale (F0, rugosità, solchi per faccia)
src/scenes/
  CymbalScene.ts         orchestrazione: spec → geometria, bake, uniform, camera
  cymbal/geometry.ts     profilo → BufferGeometry di rivoluzione (sopra, sotto, bordo, foro)
  cymbal/material.ts     NodeMaterial TSL
  cymbal/hammerBake.ts   colpi → mappa di profondità in RenderTarget (quad istanziati, blending MAX)
src/ui/                  UI HTML di produzione (passi, preset, riepilogo)
src/audio/               sintesi modale offline (Fase 5)
```

`CymbalSpec` è l'unica fonte di verità: la UI la modifica, un `Signal` notifica la scena, che rigenera solo ciò che è cambiato (uniform → gratis; martellatura → rebake; forma → nuova geometria).

## Fase 1 — Modello dati e geometria parametrica

Unità reali (metri, grammi), così pesi e spessori sono verificabili.

| Parametro | Range | Note |
|---|---|---|
| Tipo | splash, hi-hat, crash, ride, china | fissa default e limiti degli altri parametri |
| Diametro | splash 6–12", hi-hat 13–15", crash 14–20", ride 18–24", china 12–22" | |
| Classe di peso | 7 classi, da extra light a extra heavy | 20": 1570 g → oltre 2892 g; scala con r² |
| Campana | diametro 10–14 cm su ride, altezza 1,1–1,7 cm; forma (tonda, piatta, a cono per china); assente (flat ride) | giunzione campana-arco da spigolo netto a raccordo morbido |
| Profilo | altezza dell'arco 2,2–5,1 cm (misure su ride) | basso / medio / alto |
| Rastremazione | centro 0,9–1,5 mm → bordo 0,5–0,9 mm (crash); quasi nulla su hi-hat e china | |
| Foro | 12,7 mm (1/2") | |
| China | flangia esterna rivolta verso l'alto | |

- `profile.ts` calcola lo spessore dal peso scelto (massa = volume del solido di rivoluzione × densità) e viceversa, e mostra i grammi nel riepilogo.
- Geometria: profilo 2D campionato fitto e ruotato; facce superiore e inferiore separate dallo spessore reale, bordo arrotondato, foro centrale. La tangente è analitica (direzione circonferenziale), niente attributo tangent e niente mikktspace.
- Test unitari: profilo continuo, peso entro la classe per ogni combinazione tipo/diametro, round trip della query string.

## Fase 2 — Materiale "da fabbrica"

Ha sostituito tutte le texture ereditate. Come è realizzato:

- **Martellatura**: i colpi vengono stampati in una mappa di profondità dall'alto; il materiale ne ricava la pendenza. Profondità positiva con blending MAX, perché three azzera i valori negativi in uscita da un materiale.
- **Tornitura**: anelli da una sequenza di 1024 solchi. Quando un solco scende sotto il pixel la varianza della pendenza allarga il lobo GGX radiale.
- **Ossido**: dove il tornio non è passato (zone grezze, fondo delle fossette profonde) resta la crosta scura.
- **Luce**: studio renderizzato in Blender e prefiltrato offline (`studio-env.png`), letto lungo 13 direzioni attraverso i solchi; niente PMREM né texture float a runtime.
- **Viste**: `?view=hero|top|bell|edge|profile|under` in raggi del piatto, `stand` ad altezza fissa. Inquadratura adattata allo spazio libero attorno ai controlli.
- **Riferimenti fotografici e usura**: [Zildjian K Constantinople 18″](https://zildjian.com/products/k-constantinople-crashes) e [Pearl C-930](https://memphisdrumshop.com/products/pearl-c-930-straight-cymbal-stand-c-930). Le foto servono solo per il confronto. Il nuovo studio ha un diffusore ampio, pannelli verticali e riflettori a terra. Rimossa la schiarita separata della ferramenta. Baku 0.7.2 genera le fibre del feltro e quattro zone di contatto sintetiche in scala fisica. L'olio modifica la riflessione nelle due direzioni di tornitura. `wear.png` copre l'intero disco: graffi, inclusioni, aloni da sfregamento. Il seed varia la martellatura e ruota l'usura sul piatto. Intensità, posizioni e dimensioni sono stime visive. [Prima e dopo](screenshots/look-handling.jpg) · [Asta](screenshots/mount.jpg).

### Iterazioni precedenti

- **Passata di look (dopo il primo deploy)**: lo shading risultava piatto. Ora la luce chiave è una striscia stretta con centro caldo e bordi sfumati (`core`, `feather`), l'ambiente è più scuro, e il metallo ha bande tonali concentriche (`tonalBands`) e auto-occlusione analitica attorno a campana e foro. Dietro il piatto c'è un alone scuro (`src/scenes/cymbal/backdrop.ts`) al posto del nero pieno. Confronto in `docs/screenshots/look-before-after.jpg`.
- **Passata sulle reference** (foto di piatti veri da Wikimedia Commons, usate solo come riferimento visivo e non incluse nel repo: un flat ride Anatolian sotto luci miste e un K Constantinople in luce diffusa). Cosa ne è uscito:
  - più strisce di luce strette a temperature diverse, e lobo lungo i solchi più stretto (`alphaGroove` 0,14 → 0,075): una striscia radiale per luce, come nelle foto;
  - `metal-detail.png`: ondulazione centimetrica della lastra martellata, che spezza i bordi delle strisce; canale B per ossidazione irregolare;
  - `lathe.png`: una riga di tornitura con 256 solchi a cuspide di passo e profondità variabili, filtrata dai mip a distanza; sostituisce il treno sinusoidale;
  - la tornitura è disegnata ad anelli e non a spirale: la fase della spirale faceva zigzagare l'onda larga dentro i riflessi stretti;
  - l'antialiasing speculare usa solo le derivate del dettaglio, non quelle della normale della mesh, che stampavano la triangolazione nei riflessi.
  Confronto in `docs/screenshots/look-references-pass.jpg`. Baku non era raggiungibile dalla sessione: le texture sono generate con Blender.
- **Studio cotto**: le luci analitiche sono sostituite da una stanza modellata in `scripts/assets/bake_studio_env.py` (softbox chiave con striscia calda, finestra alta con montanti, lampadine al tungsteno, abat-jour, stativi) e renderizzata a 360° in Cycles. `studio-env.png` contiene 6 livelli equirettangolari impilati, ognuno sfocato il doppio del precedente in luce lineare, codificati `sqrt(radianza / 32)` a 8 bit con dithering: niente texture float, mip o PMREM a runtime. Il materiale fa due letture per tap. Per spostare una luce si modifica lo script e si rilancia `pnpm bake:env`; `SCENE_CONFIG.studio.gain` resta l'unico controllo a runtime. Confronto in `docs/screenshots/look-studio-env.jpg`.
- **Strisce nitide e nuclei scuri**: il lobo attraverso i solchi usa 13 letture invece di 9 e la sfocatura di ogni lettura somma in quadratura larghezza del lobo e ampiezza del tratto che rappresenta, così le strisce hanno bordi più netti. Dove un colpo di martello è abbastanza profondo da essere solo sfiorato dall'utensile resta un velo di ossido (`pit`): nucleo scuro e più ruvido, come nei K Constantinople. La tornitura `skim` salta i colpi oltre 0,2 mm (prima 0,08 mm, che lasciava dischi neri netti). Brilliant: `alphaRadial` 0,13 → 0,2. Albedo dell'ossido grezzo alzato perché nello studio cotto risultava quasi nero. Tutti valori tarati a occhio. Confronto in `docs/screenshots/look-sharp-streaks-dark-cores.jpg`.

**Lega** — cambia il colore F0: più stagno, metallo più pallido e meno rosso.

| Lega | Composizione | Colore |
|---|---|---|
| B20 | 80/20 Cu/Sn | oro pallido desaturato |
| B15 / B12 / B10 | intermedie | giallo |
| B8 | 92/8 | arancio ramato |
| Ottone | 63/37 Cu/Zn | giallo netto |
| Alpacca | 88/12 Cu/Ni | argenteo |

**Tornitura** — è il cuore dell'aspetto di un piatto: un utensile incide una spirale continua, e i solchi quasi concentrici allargano i riflessi solo in direzione radiale (il riflesso "a farfalla" che ruota con la luce).
- Due rugosità indipendenti: bassa lungo il solco, alta attraverso.
- Profilo dei solchi come funzione del solo raggio (LUT 1D): da vicino perturba la normale, da lontano la sua varianza confluisce nella rugosità radiale, così non c'è aliasing.
- Stili: fine ("pinpoint"), tradizionale a lama larga, a bande larghe, passata leggera, nessuna. Irregolarità manuale del passo.
- Zone: campana grezza, bande tornite alternate a bande grezze, sopra e sotto indipendenti.
- Dettaglio chiave: sui piatti molto martellati l'utensile salta il fondo delle fossette, che restano scure dentro le zone lucide. Si ottiene mascherando la tornitura con la mappa d'altezza della martellatura.

**Martellatura** — una lista di colpi generata da seed (500–7000, come nei piatti reali), stampata in una mappa d'altezza con proiezione planare dall'alto: nessun polo, nessuna cucitura.
- Controlli: disposizione (irregolare a mano, anelli concentrici a macchina, raggi), densità, dimensione del martello, profondità, forma (tonda, ovale), zone (campana sì/no, sopra/sotto), seed "rigenera".
- Cottura con un pass a frammento in `RenderTarget`, non compute: gira identica su WebGPU e sul fallback WebGL2. Si ricuoce solo quando cambiano questi parametri.

**Finitura** — strati sopra il metallo:

| Finitura | Resa |
|---|---|
| Tradizionale | satinato brillante, solchi netti, lacca trasparente sottile |
| Brilliant | lucidato a specchio: solchi smussati ma visibili, le fossette diventano piccoli specchi concavi |
| Grezza (raw / dry) | crosta d'ossido scura e opaca lasciata dal forno |
| Sabbiata | lucentezza semi-opaca, solchi visibili ma diffusi |
| Patina / vintage | oro brunito, meno lucido |
| Dual | centro grezzo, fascia esterna tornita e lucida, confine netto |
| Colorata | velatura traslucida: solchi e colpi restano visibili |

**Luce** — un piatto si legge dai riflessi, quindi serve uno studio: softbox analitici o area light al posto dell'unica luce puntiforme, e IBL anisotropo a più campioni lungo l'asse del lobo (il singolo campione attuale sfoca la striscia radiale). Iridescenza da diffrazione sulla tornitura fine come opzione, a intensità bassa.

## Fase 3 — UI del configuratore

`pnpm check:ui` guida il pannello in Chrome headless (controlli → link e piatto, click sul piatto ricentrato, click sul pannello muto).

- UI HTML di produzione; Tweakpane resta solo per il look-dev sotto `?debug`.
- Passi nell'ordine di fabbrica: tipo → misura e peso → campana e profilo → lega → martellatura → tornitura (sopra / sotto) → finitura → extra.
- **Preset per archetipo** come punto di partenza (nomi generici, niente nomi di modelli commerciali): tradizionale, brilliant, dark/dry grezzo, jazz ride martellato a mano, rock pesante, china.
- **Camera per passo** con `CameraRig.transitionTo`: primo piano sulla campana, luce radente per la tornitura, lato inferiore, profilo di taglio.
- Riepilogo sempre visibile: scheda tecnica (diametro, grammi, lega) e descrittori sonori derivati (altezza, sustain, attacco, brillantezza, secchezza), con una frase per ogni scelta ("martellatura profonda: più secco e trashy").
- Stato nella query string: link condivisibile senza backend. Confronto A/B tenendo premuto, esportazione screenshot.
- Accessibile da tastiera, `prefers-reduced-motion` rispettato.

## Fase 4 — Contesto ed extra

- Asta con feltri e dado; hi-hat come coppia (il piatto sotto è più pesante).
- Fori di sfiato (cerchi e asole), rivetti, bordo ondulato.
- Marcature: logo serigrafato personalizzabile (testo dell'utente), misura e grammi scritti a mano sotto la campana.
- Pavimento con ombra di contatto analitica.

## Fase 5 — Suono

Come è realizzato:

- `deriveAcoustics(spec, shape)` produce il banco di modi (frequenza, T60, guadagno per zona) e il carattere (brillantezza, sustain, tendenza al wash). I modi sotto ~350 Hz sono attenuati: un disco piccolo rispetto alla lunghezza d'onda irradia poco.
- `renderStrike` sintetizza il colpo offline in PCM mono, in un Worker; `CymbalVoice` lo riproduce come buffer tramite `AudioManager`. I tre colpi forti sono pre-renderizzati 250 ms dopo ogni modifica.
- `pnpm check:strike` clicca il piatto in Chrome headless e verifica cosa arriva a Web Audio.

Cliccando il piatto lo si colpisce e lo si sente; il suono cambia con le scelte.

- Sintesi modale: banco di 300–600 modi smorzati, frequenze dai fit misurati (f = c·m^k, k ≈ 1,73 → 1,60) scalate con spessore / raggio².
- I parametri agiscono come nella realtà: diametro abbassa il tono e allunga il sustain; peso lo alza e dà più definizione; profilo alto è più acuto e secco; la martellatura sdoppia i modi (battimenti); grezzo e sabbiato accorciano il decadimento; i fori lo troncano.
- Un banco lineare suona come una campana, non come un crash: la cascata di energia verso le alte frequenze va imitata con inviluppi ritardati sui modi alti, glissando iniziale e rumore filtrato tra 3 e 8 kHz, tutti proporzionali alla forza del colpo e inversi allo spessore del bordo.
- Rendering offline in un Worker a ogni cambio di configurazione (2–3 dinamiche × campana / arco / bordo), poi riproduzione da `AudioBuffer` con `AudioManager`. Nessun vincolo di tempo reale.
- Feedback visivo: oscillazione smorzata del piatto sull'asta, guidata dal clock dell'engine.

Obiettivo dichiarato: un'anteprima plausibile e coerente con i parametri, non una simulazione fisica fedele.

## Fase 6 — Hardening e rilascio

Audit zero-alloc e `dispose()`, `pnpm bench`, prova su mobile e su fallback WebGL2, nuovi golden per ogni preset, `pnpm smoke:release`, immagine OG.

## Limiti noti della ricerca

- Nessuna fonte pubblica misura diametro e profondità dei colpi di martello né passo e profondità dei solchi. Stime di lavoro, da tarare a occhio su foto: colpi 5–25 mm di diametro e meno di 1 mm di profondità; passo dei solchi 0,2–0,5 mm (fine), 0,5–1,5 mm (tradizionale), 3–10 mm (bande larghe).
- Nessun F0 misurato per i bronzi B8 e B20 è stato estratto: i colori di partenza sono stime da tarare su foto.
- L'effetto sonoro della finitura brilliant e della dimensione della campana è descritto in modo contraddittorio dalle fonti.

## Decisioni prese

1. **Ambito**: un piatto alla volta.
2. **Suono**: incluso (Fase 5).
3. **Target**: desktop e mobile, con fallback WebGL2.
4. **Finalità**: vetrina, nessun prezzo né ordine.

## Decisioni aperte

- **Direzione visiva della UI e dello studio**: da definire prima della Fase 3.

## Fonti principali

- Leghe e processo: https://en.wikipedia.org/wiki/Cymbal_alloys · https://en.wikipedia.org/wiki/Cymbal_making · https://cymbal.wiki/wiki/Alloys · https://drummagazine.com/a-tour-of-the-zildjian-cymbal-factory/ · https://sabian.com/the-fine-art-of-lathing/ · https://www.bosphoruscymbals.com/company/how-we-make-cymbals/
- Martellatura e tornitura: https://black.net.nz/avedis/hammering.html · http://www.cymbalutopia.com/www.cymbalutopia.com/Lathing.html
- Geometria e pesi: https://doi.org/10.1121/1.5091013 · http://buckblech.de/images/pdf/dasBecken.pdf · http://cymbalutopia.com/www.cymbalutopia.com/Cymbals_101_%26_Weight_Table.html
- Acustica: https://www.jstage.jst.go.jp/article/ast/22/3/22_3_177/_pdf · https://hal-ensta-paris.archives-ouvertes.fr/hal-01134639 · https://www.dafx.de/paper-archive/2019/DAFx2019_paper_48.pdf
- Rendering: https://google.github.io/filament/Filament.md.html · https://www.jcgt.org/published/0010/02/02/paper.pdf · https://xavierchermain.github.io/publications/aniso-ibl · https://arxiv.org/pdf/2203.11904
- Configuratori esistenti: https://sabiancustomshop.com/ · https://trxcymbals.com/product/custom-cymbals/ · https://www.premierguitar.com/fender-unveils-the-mod-shop
