# Riflessi, rimbalzo e contatto in screen space

> **Stato: ricetta.** Il template non include questo pass. Il metodo viene da una produzione WebGPU. Il riferimento numerico, su una sezione verticale, è in [`tests/screen-traced-light.test.mjs`](../../tests/screen-traced-light.test.mjs) e gira con `pnpm test`.

**Perché non è nel template.** Servono normali e roughness per pixel: un target in più in ogni scena. La demo e molti progetti non hanno superfici lucide che lo giustifichino.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Superfici lucide che riflettono oggetti visibili in movimento | Questa ricetta |
| Un solo pavimento piano | Riflesso planare |
| Scena statica | Bake o environment map |
| Solo occlusione | GTAO del template |

## 2. Tre pass che condividono i dati

1. **Riduzione a 1/8 per lato**: radianza e profondità lineare in un `rgba16float`. Media solo i campioni dello **strato più vicino**: mescolare le due parti di una silhouette crea una superficie che non esiste. Limita la radianza, altrimenti un punto molto luminoso lampeggia.
2. **Traccia a 1/4 per lato** (1/6 su mobile): riflessi, rimbalzo diffuso e contatto leggono la stessa texture ridotta.
3. **Composizione piena**: quattro campioni bilineari pesati per differenza relativa di profondità.

Va dopo GTAO e prima di bokeh e bloom. Se tutti e tre gli effetti sono a zero, salta tutti i pass e leggi la scena originale.

## 3. Tracciamento

- Passi quadratici: fitti vicino all'origine, radi lontano. Otto su desktop, cinque su mobile.
- Un colpo vale solo se al passo precedente il raggio era **davanti** alla superficie e ora è appena dietro. Lo spessore ammesso cresce con la distanza.
- Scarta le superfici colpite da dietro e quelle quasi complanari con l'origine.
- Sfuma vicino ai bordi dello schermo, con la distanza e con la roughness.
- **Raggio mancato = 0**, se il colore base contiene già l'ambiente. Aggiungerlo di nuovo lo raddoppia.
- Escludi le luci già presenti nello speculare analitico, altrimenti compaiono due volte.

**Rimbalzo e contatto** usano cinque campioni a spirale. Togli un piccolo margine dal coseno: la profondità ridotta fa illuminare i piani da sé stessi. Limita il contatto alle coppie dinamico–statico se l'AO statica è già cotta.

## 4. Prova e costo

La prova copre silhouette, ricostruzione ai bordi, distanza di un riflesso noto, oggetto in primo piano e raggio fuori schermo. Sulla GPU verifica viste radenti, ogni effetto da solo e l'identità dell'immagine quando sono tutti spenti.

| Voce, 1080p | Costo |
|---|---|
| Target | 9,2 MiB: 1/8 e 1/4 in `rgba16float`, pieno in `rg11b10ufloat`. Il calcolo dai formati coincide con la differenza misurata in una produzione (243,7 contro 234,5 MiB). Escluse normali e roughness, già presenti |
| Tempo GPU | Prove singole, più variabili della differenza fra le due: nessun costo dichiarabile |

Misura il costo nel tuo progetto con `pnpm bench` e varianti alternate.

## 5. Limiti

Ciò che è fuori schermo o coperto non si riflette. Un oggetto che esce dall'inquadratura fa cambiare i riflessi: tieni sempre una sorgente di riserva. Con la TRAA attiva i riflessi si muovono in modo diverso dalla superficie e possono lasciare scie.
