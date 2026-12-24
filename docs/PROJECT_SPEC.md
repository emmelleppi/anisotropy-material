# PROJECT_SPEC — Cymbal Configurator

## Stack & Look Lock

| Chiave | Valore |
|---|---|
| `backend` | `three-webgpu` (Three.js 0.187 `WebGPURenderer`, fallback WebGL2 automatico) |
| `shaderLanguage` | TSL (`three/tsl`), solo `THREE.NodeMaterial` custom; nessun materiale PBR né `THREE.Light` |
| `assetFormat` | Geometria di rivoluzione e martellatura generate a runtime. PNG in `public/textures/`: `studio-env.png` (Cycles, `pnpm bake:env`), `lathe.png`, `metal-detail.png` e `wear.png` (Blender, `pnpm bake:maps`), `felt.png` e `prints.png` (Baku, `pnpm bake:felt` e `pnpm bake:prints`), `hardware.png` (Blender, `pnpm bake:stand`), più il blue noise del `PostStack`. Nessun asset del vecchio progetto. `public/models/stand.glb` (`pnpm bake:stand`): senza materiali, compresso con gltfpack (Meshopt e quantizzazione, 181 KiB), parte, occlusione e compressione nel colore di vertice. `src/scenes/cymbal/studioIrradiance.ts` è generato da `pnpm bake:env` |
| `colorPipeline` | HDR lineare → `PostStack` (bloom pyramid, Khronos PBR Neutral, SMAA) → sRGB. Neutral e non AgX perché conserva la tinta della lega nelle alte luci |
| `allowedDependencies` | runtime: `three`. Dev: `tweakpane`, `vite`, `typescript`, `@biomejs/biome`. Ogni altra dipendenza va approvata |
| `goldenCheckUrl` | `/?fixTime=2.5&hideUi&dpr=1` (`pnpm golden`) |

Valori estetici approvati: `src/scenes/sceneConfig.ts`. Non si toccano durante refactor tecnici.

## Stato

- [x] **Fase 0 — Migrazione**: rimossi React/r3f/drei/leva/postprocessing/mikktspace/glslify; progetto riallineato al template; shader GLSL portato in TSL (`src/scenes/cymbalMaterial.ts`).
- [x] **Fase 1 — Modello dati e geometria parametrica**: `src/configurator/` (spec, catalogo, profilo, stato in URL, store) e `src/scenes/cymbal/geometry.ts`. Controlli di forma sotto `?debug`; il materiale è ancora quello ereditato.
- [x] **Fase 2 — Materiale "da fabbrica"**: lega, martellatura, tornitura e finitura guidano un `NodeMaterial` con mappe di dettaglio (`src/scenes/cymbal/material.ts`, `hammerBake.ts`, `src/configurator/hammering.ts`, `surface.ts`). Rimandati: finitura dual come preset, velatura colorata, lacca trasparente, iridescenza da diffrazione, area light LTC.
- [ ] **Fase 3 — UI del configuratore** (in corso): prima versione semplice in `src/ui/ConfiguratorPanel.ts`, con controlli HTML nativi nell'ordine di fabbrica, viste, audio on/off, copia link e reset. Il piatto viene ricentrato nell'area lasciata libera dal pannello (`CymbalScene.setFrameShift`). Mancano: direzione visiva, preset, transizioni di camera, anteprime delle opzioni, testi in italiano.
- [ ] Fase 4 — Contesto ed extra. Asta fissa a base piatta: due tubi cromati, raccordo singolo, tre gambe basse, piedini in gomma, supporto raccordato, feltri, farfalla e filettatura M8. `top` e `seat` seguono l'altezza del foro e il tubo entra in `base`. `floor.ts` disegna assi satinate, ombre analitiche di piatto, asta e gambe, contatto dei piedini, riflesso del piatto e giunti sfocati. Mancano: hi-hat a coppia, fori, rivetti, marcature.
- [x] **Fase 5 — Suono**: sintesi ibrida dal punto di contatto, dalla forza e dalla configurazione. Il colpo o la riattivazione del suono richiedono la sessione `playback` se disponibile e sbloccano Web Audio sul gesto, con un secondo tentativo a `touchend`. La riproduzione attende lo stato `running`; il limite di 700 ms vale per i colpi dal vivo. I confronti A/B con volume compensato possono richiedere più tempo per sintetizzare entrambi i piatti; una nuova richiesta annulla la precedente. Rimandati: fori, hi-hat chiuso e regolazione del volume. Restano da verificare la resa a orecchio e l'uscita su un iPhone fisico.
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
src/audio/               sintesi modale e registrazioni elaborate in Worker (Fase 5)
```

`CymbalSpec` è l'unica fonte di verità: la UI la modifica, un `Signal` notifica la scena, che rigenera solo ciò che è cambiato (uniform → gratis; martellatura → rebake; forma → nuova geometria).

## Fase 1 — Modello dati e geometria parametrica

Unità reali (metri, grammi), così pesi e spessori sono verificabili.

| Parametro | Range | Note |
|---|---|---|
| Tipo | splash, crash, ride, china | hi-hat nascosto nei selettori; i link `?type=hihat` restano utilizzabili |
| Diametro | splash 6–12", hi-hat 13–15", crash 14–22", ride 18–24", china 12–22" | |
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

- **Asta a base piatta**: proporzioni ispirate alla [DW 6000 Ultralight Straight](https://www.dwdrums.com/products/dwcp6700ul-6000-ultralight-cymbal-stand/). `scripts/assets/build_stand.py` genera 39.024 triangoli, contro i 92.376 precedenti, e una mappa ripetibile di 24 mm (256², R pendenza delle righe, G variazione della lucidatura, B grana). `COLOR_0`: R identifica sei materiali, G misura la visibilità locale con 128 raggi, B pesa la compressione del feltro. L'asta resta ferma. `mount.ts` approssima la curvatura al contatto con un profilo quadratico e usa l'inclinazione attuale e precedente per i feltri. La campana e il bordo delimitano il riflesso sul cromo; colore e sfocatura dipendono da lega e finitura. È un'approssimazione analitica che segue l'inclinazione complessiva, senza simulare ogni ondulazione del bordo. [Confronto](screenshots/stand-comparison.jpg).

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

### Modello e limiti

- `scripts/assets/bake_modes.py` risolve offline un guscio poco profondo di rivoluzione, con foro appoggiato, bordo libero e spostamenti nel piano condensati staticamente. Riferimento: Crash B20 18″ da 1606 g, campana tonda, profilo 0,5. `shellModes.json` contiene 32 ordini angolari × 8 rami per 45 combinazioni (5 spessori relativi al raggio × 3 curvature × 3 rastremazioni). Le forme radiali sono campionate in 33 punti per le tre rastremazioni al profilo e spessore di riferimento. Su sette ordini del Crash di riferimento, lo scarto massimo fra 160 e 320 elementi radiali è 1,82%.
- `shellSensitivity.json` contiene per ciascun modo 56 rapporti: due bordi × (tre forme di campana × tre diametri × tre altezze + una variante senza campana). Si interpola dentro ciascuna griglia e si moltiplicano i risultati. Le interazioni fra le due griglie, la variazione del foro relativo e le forme radiali fuori riferimento restano approssimate. Massa, diametro e proprietà elastiche determinano spessore relativo e scala di frequenza; `METALS` contiene stime nominali. Si limita il numero di modi riprodotti per banda e ramo.
- `hammerResponse.ts` proietta posizione, area, profondità e forma delle impronte su 64 anelli e sulle armoniche angolari di ordine doppio. La partecipazione di ogni modo determina orientamento, separazione delle frequenze e smorzamento. La pendenza delle impronte stima la dispersione. Al contatto si valuta la profondità locale con lo stesso profilo ellittico del materiale. L'incrudimento e le tensioni residue sono stimati dalle impronte; il modello non risolve la deformazione plastica.
- `acousticSurface.ts` approssima la flessibilità su 64 anelli in base a spessore, passo e pendenza dei solchi su entrambi i lati. La risposta locale all'attacco dipende dalla faccia colpita e dalla copertura della tornitura. Brillantezza e smorzamento agiscono anche sulle registrazioni. I coefficienti per torniture e finiture sono stime: mancano registrazioni dello stesso piatto prima e dopo queste lavorazioni. Rami superiori, parziali della campana, tensioni interne e difetti sono approssimati o esclusi.
- `Strike strength` (10–100%) regola intensità e oscillazione. `CymbalScene` trasmette raggio, angolo e faccia. `StrikeMemory` evolve le ampiezze complesse smorzate fra i colpi e stima la velocità locale per modificare l'eccitazione e il glissando iniziale. Il trasferimento non lineare fra tre bande dipende dalla forza, dal punto e dall'energia accumulata. La risposta di un rullo è una sovrapposizione con accoppiamento stimato a ogni impatto. L'oscillazione 3D segue il clock dell'engine.
- `strikeMotion.ts` somma all'inclinazione sull'asta due modi di flessione smorzati, con due e tre diametri nodali. Il bordo risponde alla distanza dalla campana, agli spessori calcolati dalla massa, alla forza e alla direzione del colpo. La deformazione e la sua pendenza si annullano alla campana. Il vertice TSL e il raycast usano la stessa base; le normali seguono la flessione e la TRAA riceve anche la posa precedente. Le ampiezze e le frequenze visive sono stime. `prefers-reduced-motion` disattiva entrambe le oscillazioni lasciando l'audio attivo.
- `public/audio/residuals.bin` (CYM2, 1.969.764 byte) contiene 13 analisi mono a 24 kHz, compresse logaritmicamente a 8 bit: 60 ms di attacco, 5 s di componente tonale separata con maschera STFT e 470 fotogrammi di 64 bande per il wash. Il Worker ricostruisce il wash con fasi pseudocasuali e IFFT sovrapposte, corregge le frequenze secondo quattro gruppi di modi e regola apertura e decadimento delle bande. La componente tonale viene ricampionata separatamente. Se i dati mancano o hanno una versione errata resta la sintesi modale. Un colpo in elaborazione, uno in attesa, massimo quattro voci. `pnpm check:strike` verifica il master al primo tocco e dopo una sospensione.

### Taratura e ascolto

- [Crash Cymbal Sounds](https://doi.org/10.17632/9tytvdxd24.1), Boratto, Cury e Goliatt, CC BY 4.0: tre Crash 18″ integri, microfono AKG C414, ambiente 1. Per ogni strumento si sceglie fra le prime dieci riprese quella più vicina al centroide mediano in sei finestre. Sono esemplari diversi: le differenze osservate dipendono anche dalla costruzione e dall'usura. [Big Rusty Drums](https://audizer.com/free-drum-kits/big-rusty/) di Karoryfer Samples, versione Audizer, CC0, fornisce Ride, Ride Bell, China, Crash e Open Hat, piano e forte. Lo Splash usa la registrazione di un Crash trasposta. [Attribuzioni e modifiche](../public/audio/credits.txt).
- `pnpm fit:audio` tara sulle riprese 1–10 l'attacco e le curve di livello ed equalizzazione a 650 Hz del bordo del Crash per 3,6 s. Per B12 e B15 si interpolano le correzioni e le potenze delle registrazioni B10 e B20.
- `pnpm check:audio` confronta il Crash 18″ (raggio 0,97, angolo 0, forza 90%, primo colpo, senza riverbero) con la mediana delle riprese 11–15 di ciascun esemplare. Centroide di potenza su 20 finestre di Hann contigue da 100 ms, segnali a 24 kHz. Scarto assoluto medio rispetto alla versione `46f335a`: B8 da 52 a 48 Hz, B10 da 429 a 409 Hz, B20 da 204 a 163 Hz. La metrica riguarda la brillantezza degli stessi strumenti usati per la taratura. La generalizzazione ad altri esemplari e il realismo percepito sono da verificare.
- Il controllo stampa anche i tre maggiori picchi fra 100 e 2500 Hz, la densità spettrale tramite entropia, una stima del rapporto fra picchi e rumore, il calo di energia integrata da −5 a −25 dB in tre bande e il primo istante a metà della potenza massima sopra 2,5 kHz. Sul B10 quest'ultimo cade a 430 ms contro 10 ms nelle riprese di verifica. `--drums` confronta le dinamiche medie di Big Rusty senza assumere che massa, geometria e intensità del colpo coincidano.
- `pnpm check:parameters` confronta 120 coppie su 20 campi, con i preset per il tipo e singole variazioni sul Crash per gli altri campi. A forza e coordinate fisse confronta i livelli relativi in sette bande e cinque intervalli fino a 3 s. Una differenza RMS di almeno 0,35 dB su campana, arco o bordo supera il controllo automatico. È una soglia di regressione; l'udibilità dipende dal punto d'impatto e dall'ascolto. [Confronto a colpo fisso](https://cymbals.emmelleppi.me/audio/#surface): tornitura inferiore Fine/Wide, poi finitura Traditional/Brilliant.
- [Prova alla cieca](https://cymbals.emmelleppi.me/audio/): registrazione, Hybrid e Neural, ordine casuale, RMS allineato e dissolvenza finale. Sette prove: Crash B20, B10 e B8 (ripresa 11), arco e campana del Ride, China e hi-hat aperto (dinamica media). Nessuna raccolta di dati.
- **Compare sounds · A/B** nel configuratore confronta una copia temporanea A con la configurazione corrente B, senza riverbero o energia precedente. Stessa forza, angolo 0,65 rad e raggio relativo 0,12, 0,54 o 0,97. La compensazione facoltativa attenua il più forte secondo l'energia ponderata K nei primi tre secondi. Il ciclo ripete A e B ogni tre secondi e si ferma quando si cambia configurazione, si suona il piatto o si nasconde il pannello o la pagina.

### Neural · beta

- Motore opzionale `?sound=neural`, selezionabile in **Sound engine**. **Save A** memorizza anche il motore. In assenza della banca resta la sintesi modale.
- `pnpm train:audio` usa PyTorch offline su CPU (ambiente di riferimento: Python 3.12, torch 2.8.0, NumPy 2.2.4, SciPy 1.15.2). Dati: 30 colpi dei tre Crash, aggregati per esemplare, e 10 colpi di Big Rusty, piano e forte. Le interpolazioni sintetiche fra spettri in potenza aumentano le combinazioni di contatto, dinamica e lega. Non forniscono nuove misure di lavorazioni.
- `washNet.json` (17→48→48→64) genera 470 spettri da 64 bande a partire da 13 pesi di articolazione normalizzati in potenza e quattro coordinate temporali. L'addestramento minimizza l'errore sulle ampiezze logaritmiche e sulla potenza complessiva a ogni istante. Il DSP applica i rapporti di frequenza del FEM, l'apertura dipendente dall'energia e il decadimento, poi ricostruisce il segnale con fasi deterministiche e IFFT. Il FEM opera a valle della rete: mancano misure geometriche sufficienti per apprenderne le relazioni dai file audio.
- `responseNet.json` (17→24→24→3) apprende i guadagni di tre bande complementari a 500 e 2200 Hz. Si ottimizzano centroide ed energie delle bande sul segnale sintetizzato, includendo i termini incrociati di fase fra i filtri. I guadagni sono limitati a ±8 dB e tornano a zero dB entro 2,45 s. Il Crash trasposto usato per lo Splash è escluso da questa correzione. Le due reti hanno 7.459 parametri in totale, pesi quantizzati a 8 bit per riga, inferenza TypeScript nel Worker. L'attacco e la componente tonale usano ancora la banca CYM2.
- Scarto medio assoluto del centroide nei primi due secondi, Hybrid → Neural: sui Crash B20 163 → 157 Hz, B10 409 → 414 Hz, B8 48 → 38 Hz. Sui quattro colpi medi Big Rusty 385 → 178 Hz. Il B10 mantiene un'apertura tardiva (410 ms contro 10 ms); sul China migliora il centroide ma il decadimento in banda bassa si accorcia a 1,26 s contro 2,23 s misurati.
- Controllo esterno `--unseen`: 12 colpi per kit (Crash, Ride, campana, hi-hat aperto × tre dinamiche), esclusi da banca, taratura e training. Scarto medio su [Unruly](https://audizer.com/free-drum-kits/unruly-snares/) di Karoryfer Samples 1.095 → 1.042 Hz; su [Virtuosity Jazz](https://audizer.com/free-drum-kits/virtuosity-jazz/) di Versilian Studios, esecuzione di Austin McMahon, 997 → 819 Hz. Edizioni Audizer, CC0. Sono confronti con i preset: geometria, forza e microfonazione possono differire. Il centroide misura la distribuzione dell'energia spettrale; la preferenza all'ascolto richiede una prova con persone.

### Confronto Paiste

[Sette confronti](https://cymbals.emmelleppi.me/audio/paiste/) con 39 riprese indipendenti di quattro piatti B8 del [Salamander Drumkit](https://rytmenpinne.wordpress.com/sounds-and-such/salamander-drumkit/). La [lista degli strumenti](https://github.com/studiorack/salamander-drumkit/tree/8b6faa8847b4c02f4b5dd42c1836c28ffbe89d33) assegna `ride1` sia a Paiste sia a Stagg: entrambi i Ride sono esclusi. Nessun uso delle registrazioni [riservate da Paiste](https://www.paiste.com/en/support/s-dealers/product-data). Le due reti e la banca CYM2 restano invariate.

| Riferimento | Informazioni disponibili e ipotesi | Massa simulata |
|---|---|---:|
| [RUDE Thin Crash 20″](https://www.paiste.com/en/products/models/135-thin-crash) | [Serie](https://cymbal.wiki/wiki/Paiste_RUDE) martellata a mano, senza tornitura; si assume spessore uniforme. Classe commerciale Light, [mediana di 7 esemplari](https://cymbal.wiki/wiki/Paiste_RUDE_20%22_Thin_Crash) 2.016 g. | 1.983 g |
| [Innovations Medium Crash 18″](https://cymbal.wiki/wiki/Paiste_Innovations_18%22_Medium_Crash) | [Preformatura meccanica, martellatura e tornitura a mano](https://cymbal.wiki/wiki/Paiste_Innovations). Mediana di 4 esemplari 1.466 g. | 1.473 g |
| [Innovations China 18″](https://cymbal.wiki/wiki/Paiste_Innovations_18%22_Medium_China) | Stessa serie. Si assume il Medium China a catalogo; mediana di 6 esemplari 1.176 g, sotto il minimo simulabile. | 1.338 g |
| [PST 5 Splash 8″](https://cymbal.wiki/wiki/Paiste_PST_5) | Registrazione pubblicata nel 2012, prima del [ridisegno del 2014](https://www.paiste.com/en/products/series/pst-5). Si ipotizzano classe leggera, martellatura ad anelli e tornitura. | 291 g |

`match:paiste` usa 21 riprese dispari per scegliere un preset per strumento, comune alle dinamiche disponibili, e 18 pari per confrontare i risultati sugli stessi esemplari. Colpo ipotizzato sul bordo, forza P 25%, F 75%, FF 90%. Per ogni strumento: tre profili × tre profondità × tre densità di martellatura; salvo il RUDE, anche tre torniture uguali sulle due facce. In totale 270 configurazioni. Le masse di riferimento vengono da altri esemplari e si approssimano con la classe più vicina.

Lo scarto misura i livelli relativi al massimo di ciascun segnale, con soglia −50 dB. STFT a 24 kHz, finestra Hann di 20 ms, passo 10 ms. Bande delimitate da 100, 250, 500, 1.000, 2.000, 4.000, 6.000 e 10.000 Hz; intervalli fra 0, 60, 200, 500, 1.000, 1.800 e 2.500 ms. Si minimizza lo scarto quadratico rispetto alle mediane per dinamica. Media dei sette scarti RMS sulle riprese pari: 14,10 dB con le specifiche di base, 12,70 dB dopo la ricerca, 4,52 dB con l'EQ. [Misure per dinamica](../public/audio/paiste/matches.json). I valori comprendono differenze di microfono, ambiente e gesto. Nessuna inferenza causale sulla singola lavorazione o verifica su esemplari nuovi.

**Neural · match** (`?sound=matched`) applica al segnale Neural la differenza residua in dB, limitata a ±18 dB e interpolata per tempo, frequenza e forza. Sul China si dispone solo di FF. Per i quattro Paiste la correzione si attenua verso il centro. `strength` memorizza la forza percentuale, intera fra 10 e 100.

### Calibrazione Zildjian

Analisi autorizzata dei colpi selezionabili nel lettore [Thomann Cymbot](https://www.thomannmusic.com/social_cymbot.html): 52 Crash, 30 Ride e 11 Splash Zildjian. Copertura limitata al catalogo del lettore, senza China né hi-hat Zildjian. Ogni voce di `scripts/assets/zildjianLevels.json` riporta l'articolo Thomann, il percorso su `https://www.thomann.it/`, il nome, il tipo, il diametro e le misure aggregate. Per [572221](https://www.thomann.it/zildjian_22_k_series_paper_thin_crash.htm) prevalgono i 22″ del nome e del percorso sui 21″ del campo `size`. Nessun file audio Cymbot nel progetto, nessuna richiesta a Thomann a runtime. Le reti, la banca CYM2 e le registrazioni di ascolto rimangono invariate.

1. **Misure**. 1.860 colpi distinti, verificati per modello, dinamica, zona e durata: 277 di bordo, 1.494 sull'arco e 89 sulla campana. Per i Ride si usa la media in dB delle posizioni sull'arco per dinamica. Escluse le tracce aggiuntive non selezionabili nello stesso lettore (tre per ciascuno degli articoli 295733, 430944, 248163). Livelli relativi al massimo, in decimi di dB, con le stesse bande e finestre temporali del confronto Paiste; soglia di inizio al 2% del picco con 1 ms di anticipo, analisi del lettore a 48 kHz, Hann 20 ms, passo 10 ms, FFT 1.024. Le intensità Cymbot 1, 5 e 9 vengono associate per ipotesi a 20%, 55% e 90%.
2. **Costruzione stimata**. Lega per serie: [I Family B8](https://www.thomann.it/zildjian_16_i_family_crash_medium_thin.htm), [Planet Z ottone](https://www.thomann.it/zildjian_16_planet_z_crash.htm), B20 per gli altri. Nome e famiglia guidano le ipotesi di peso, finitura, disposizione dei colpi e tornitura. `scripts/assets/match_zildjian.py` confronta 18 combinazioni per articolo (tre profili × tre coppie densità/profondità × due torniture), scegliendo il minimo errore disponibile fra i preset ancora liberi in ordine di articolo. I 93 URL identificano il preset con i soli parametri fisici. Peso effettivo, martellatura e solchi degli esemplari sono ignoti; fori EFX, campane fuori scala e finiture miste sono approssimati.
3. **Verifica**. La ricerca usa le dinamiche 1 e 9, solo 9 dove manca 1 (158833 e campana 175858). Il confronto sulla dinamica 5 usa il renderer del configuratore prima di aggiungere questo livello alle curve finali. Per 418657 manca il bordo a 5: si mantiene l'interpolazione. La verifica riguarda una forza diversa sullo stesso piatto, senza misurare la generalizzazione a nuovi esemplari.
4. **Riproduzione**. In `Reference preset` si carica la configurazione completa. Dopo le modifiche, `acousticMatch` sceglie il riferimento più vicino fra i 97 preset con uguale tipo, lega e presenza di tornitura superiore. La distanza euristica considera diametro, peso, campana, profilo, rastremazione, martellatura, tornitura e finitura; l'EQ si attenua fino a zero e può cambiare riferimento. I Ride interpolano campana, arco e bordo secondo il punto colpito. Crash e Splash hanno solo il bordo. Fuori zona, sulla faccia inferiore o senza riferimenti compatibili rimane Neural.

Scarti RMS medi in dB sui livelli relativi della dinamica 5, per coppia modello/zona. L'ultima colonna conta i casi in cui l'EQ migliora la sola configurazione stimata.

| Zona | Specifiche iniziali | Lavorazioni stimate | Con EQ | Migliorati |
|---|---:|---:|---:|---:|
| Bordo | 8,76 | 7,71 | 3,38 | 92/92 |
| Arco | 6,97 | 6,54 | 3,17 | 28/30 |
| Campana | 8,30 | 8,21 | 4,52 | 29/30 |
| Totale | 8,32 | 7,58 | 3,56 | 149/152 |

Il guadagno principale viene dall'EQ. La misura riguarda l'inviluppo spettrale nei primi 2,5 s: non valuta il realismo percepito, il timbro della coda completa o il contributo causale di ogni lavorazione.

### Predictive · beta — suono di una costruzione nuova

Il modello sperimentale nel Worker è predefinito sia senza `sound` sia con `?sound=predictive`. Hybrid si seleziona con `?sound=hybrid` e `Neural · match` conserva i 97 preset. In **Build preset** ci sono 80 costruzioni Zildjian B20: 43 Crash, 27 Ride e 10 Splash. La selezione imposta anche **Mass** in grammi; `grams` nell'URL sostituisce la massa nominale nel calcolo degli spessori e aggiorna la classe più vicina. Modificare peso, diametro o tipo ripristina la massa della classe. L'intervallo ammesso equivale a 900–3.800 g a 20″, scalato con l'area.

**Fonti e incertezza.** `scripts/assets/zildjianBuilds.json` si unisce a `zildjianLevels.json` per articolo Thomann. I campi mancanti o `null` indicano dati assenti o scartati. Le immagini originali restano fuori dal repository.

- `listings`: 190 inserzioni per 86 modelli. Aggiungere ogni suffisso a `https://memphisdrumshop.com/products/zildjian-`. `grams` è la mediana arrotondata dei pesi presenti negli URL di altre unità dello stesso modello, da una a cinque per modello. Per il [K Dark Thin Crash 18″](https://www.thomann.it/zildjian_k_regular_18_darkcrashthin.htm): [1.334](https://memphisdrumshop.com/products/zildjian-18-k-dark-thin-crash-cymbal-1334g), [1.349](https://memphisdrumshop.com/products/zildjian-18-k-dark-thin-crash-cymbal-1349g) e [1.350 g](https://memphisdrumshop.com/products/zildjian-18-k-dark-thin-crash-cymbal-1350g). La massa dell'esemplare registrato resta sconosciuta.
- `side`: `https://drumcenternh.com/cdn/shop/products/{side}`. Su 42 viste laterali, 36 superano il controllo del profilo: raggio ≥100 px, errore RMS del contorno ≤2,5 px. `silhouette` stima in mm la freccia dell'arco, il diametro della campana e la sua altezza sopra l'arco, adattando la curva di `profile.ts` alla sagoma. `rmsPx` quantifica lo scarto dalla sagoma; posa, prospettiva e differenze fra esemplari rimangono fonti di errore. I preset rispettano i limiti geometrici del configuratore.
- `photo`: `https://bdbo2.thomann.de/thumb/bdb3000/pics/bdbo/{photo}.jpg`. Di 92 immagini, 82 danno almeno un indicatore sulla fascia 53–91% del raggio. `periodMm` misura la periodicità radiale visibile in 76 immagini; si considera solo se almeno il 60% dei raggi utilizzabili concorda entro ±12% (52 immagini). `visiblePer100cm2` e `scaleMm` descrivono densità in due fasce e scala apparente di massimi di contrasto in 76 immagini. L'analisi esclude basse luci e alte luci estreme. Riflessi, loghi e facce diverse possono falsare i conteggi. Un anello visibile può comprendere più solchi. Profondità, utensili, finitura, schema di martellatura e copertura sono ipotesi per famiglia esplicite in `train_build.py`. Esempi di identificazione: [K1101 Overhammered](https://www.thomann.co.uk/zildjian_22_k_constantinople_thin_ride.htm), [K1119 Medium Thin Low](https://www.thomann.co.uk/zildjian_22_k_constantinople_low_ride.htm).

**Modello.** Esclusi sei strumenti con fori, rivetti o geometria speciale e sette in B8/ottone senza pesi. Restano 176 inserzioni, 34 profili e 69 immagini con indicatori. `buildFeatures.ts` calcola 14 ingressi: diametro, massa per area, tre rapporti geometrici, quattro parametri di martellatura, quattro di tornitura e finitura brillante. I valori mancanti usano le ipotesi del catalogo. Nessun identificativo o parametro dei preset scelti ascoltando lo stesso strumento entra nella regressione. Per ogni tipo, zona e dinamica una regressione ridge (λ=4, intercetta libera) stima il residuo fra Cymbot e Neural su 6 finestre × 7 bande. Ingressi limitati agli estremi osservati, guadagni ±18 dB, interpolazione per forza e posizione. B20 con campana tonda, faccia superiore: bordo dei Crash 14–22″ e Splash 8–12″; bordo, arco e campana dei Ride 18–23″. Altrove rimane Neural. La sintesi fisica sottostante segue anche i controlli assenti dalla regressione.

**Verifica.** `pnpm train:build --verify` ricalcola i coefficienti offline e confronta le uscite TypeScript con quelle previste. `--export` scrive modello, preset e `scripts/assets/buildValidation.json`. Per ripetere anche le misure: `python3 -B scripts/assets/measure_cymbals.py <cartella>` con FFmpeg, NumPy, SciPy e le immagini locali `hi/{photo}.jpg`, `profiles/{side}`. `pnpm check:parameters --predictive` confronta 123 coppie di impostazioni.

Ogni prova esclude tutte le dimensioni di una famiglia (42 gruppi) oppure un'intera serie (8 gruppi: A, A Custom, K, K Custom, K Constantinople, Kerope, FX, Z). Si ricalcolano coefficienti e limiti sui soli dati di addestramento. Gli errori sono misurati sul PCM sintetizzato: RMS in dB sui 42 livelli relativi dei primi 2,5 s, media sulle dinamiche disponibili e poi sulle coppie modello/zona. Totale 399 combinazioni di modello, zona e dinamica. `matched` esclude i riferimenti della famiglia in prova; `nearest` applica integralmente il residuo della costruzione più vicina nello spazio dei 14 ingressi. Il confronto con la sola geometria cambia gli ingressi della correzione, mantenendo le stesse lavorazioni nella sintesi di base.

| Prova | Hybrid | Neural | Match | Più vicino | Residuo medio | Massa e geometria | Modello completo |
|---|---:|---:|---:|---:|---:|---:|---:|
| Famiglia esclusa | 10,45 | 9,70 | 8,24 | 6,01 | 5,82 | 5,63 | 5,41 |
| Serie esclusa | 10,45 | 9,70 | — | — | 6,00 | 5,81 | 5,68 |

Con la famiglia esclusa migliorano 129/134 confronti rispetto a Neural. Le eccezioni sono la campana dell'A Custom Ride e l'arco dei Ride 217639, 253789, 430944 e 430945. Gran parte del guadagno deriva dal residuo medio. L'aggiunta delle lavorazioni alla regressione vale in media 0,22 dB per famiglia e 0,14 dB per serie; sulla campana delle serie escluse il vantaggio è nullo. Gli intervalli bootstrap per gruppi descrivono solo la variabilità degli errori osservati.

Rifacendo anche la costruzione fisica e l'addestramento senza gli indicatori di superficie si ottengono 5,41 dB; senza le sagome laterali 5,37 dB; sostituendo la massa delle inserzioni con la sola classe più vicina 5,32 dB; con la classe e senza foto 5,28 dB. Questi dati rendono i preset ispezionabili e modificabili, ma il test non dimostra un beneficio acustico delle fotografie o dei pesi di altri esemplari. Per isolare il contributo di una lavorazione servono misure sullo stesso piatto prima e dopo l'intervento.

**Altre registrazioni.** `pnpm train:build --kit unruly-snares.zip --kit virtuosity-jazz.zip` confronta il modello installato con due kit esterni, usando Crash e Ride predefiniti e associando soft/medium/hard a 20/55/90%. Dimensioni, costruzione, forza e microfonazione effettive sono ignote. Sui sei confronti (bordo Crash, arco e campana Ride per kit) le medie sono 9,86 dB Hybrid, 9,58 Neural e 9,65 Predictive. Rispetto a Neural, Predictive migliora entrambe le campane e peggiora entrambi gli archi. Il vantaggio riscontrato in Cymbot non si ripete in media su questi kit. Restano da verificare la resa all'ascolto e la generalizzazione su una seconda raccolta con costruzioni documentate.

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
