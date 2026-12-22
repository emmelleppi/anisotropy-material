# Ottica di un volume: colore per spessore, ombra trasmessa e caustiche

> **Stato: ricetta.** Metodo provato in una produzione WebGPU, non incluso nel template. Il riferimento numerico, con coefficienti sintetici, è in [`tests/volume-optics.test.mjs`](../../tests/volume-optics.test.mjs) e gira con `pnpm test`.

**Problema.** Un liquido torbido cambia colore con lo spessore e proietta un'ombra colorata. Un solo esponenziale per canale RGB perde la luce diffusa e sbaglia i colori sottili.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Vetro colorato, liquido limpido | Beer: `exp(-k·d)` |
| Liquido torbido, cera, latte, inchiostro | Tabella a due flussi (§ 2) |
| Ombra colorata su pavimento o pareti, una luce dominante | Mappa nello spazio della luce (§ 4) |
| Caustiche di uno specchio d'acqua | Ricette dell'acqua in [`04`](../context/04-lighting-materials-shaders.md) |

Serve lo spessore attraversato: bake, superficie retro meno fronte, oppure [spessore animato](animated-thickness-pca.md).

## 2. Lastra a due flussi

Con assorbimento `k` e retrodiffusione `s`, nella stessa unità inversa dello spessore `d`:

```text
γ = sqrt(k (k + 2s))      r = s / (k + s + γ)      e = exp(-γ d)
R = r (1 - e²) / (1 - r² e²)          luce che torna indietro
T = (1 - r²) e / (1 - r² e²)          luce che attraversa
balistica = exp(-(k + σ) d)           σ = scattering totale: solo questa quota può focalizzarsi
s = σ (1 - g) / 2                     g = anisotropia
```

`R + T ≤ 1` sempre. La forma esponenziale evita gli overflow di `sinh` e `cosh`.

- **Media i flussi, non i coefficienti.** Calcola R e T per ogni lunghezza d'onda e poi applica pesi positivi a somma 1 per R, G e B. Con `k` 0,1 e 10 la media dei flussi vale 0,45; un coefficiente medio dà 0,006.
- **Tabella 512 × 4 `rgba16float`**, una riga per flusso, coordinata `log2(1 + d / 1 µm) / 20`. Copre da 1 µm a 1 m con errore sotto 2 × 10⁻⁴ nel caso di prova. Campiona al centro dei texel. Si ricalcola solo quando cambiano i coefficienti.
- **Scala ottica separata.** Un modello in metri di un liquido denso risulta nero. Moltiplica lo spessore per un fattore esplicito, senza ritoccare i coefficienti.

## 3. Interfaccia

`eta = IOR incidente / IOR trasmesso`. Con `eta = 1` il raggio prosegue e Fresnel vale 0: è il controllo più rapido. Se `1 - eta² (1 - cos²) ≤ 0` c'è riflessione totale e la trasmissione è zero.

Per l'uscita usa, nell'ordine: la superficie retro disegnata; se manca, lo spessore direzionale. Non unire due solidi separati dall'aria.

## 4. Ombra e caustiche nello spazio della luce

1. **Incroci.** Disegna i solidi dalla luce, senza depth test e con blending additivo. Le facce fronte sommano la distanza dal ricevitore, le facce retro la sottraggono: l'aria fra due solidi si annulla. Un secondo target con `max` conserva il primo ostacolo.
2. **Trasmissione.** Per texel: spessore × lunghezza del raggio → tabella → `trasmessa - 1`.
3. **Penombra a costo fisso.** Il raggio dipende da `lato luce · (1/ostacolo - 1/ricevitore)`. Deposita solo i quattro angoli con segno del rettangolo, poi integra per righe e per colonne. Con interi atomici il risultato non dipende dall'ordine.
4. **Caustiche.** Sposta la sola quota balistica: toglila dal texel di partenza e aggiungila a quello di arrivo, corretta per l'area proiettata. La quota Fresnel riflessa parte dalla superficie di ingresso.

La mappa si aggiorna quando si muovono solidi o luce, mai per la camera.

## 5. Errori comuni

- Fresnel applicato due volte: una nella tabella e una nel materiale. La tabella descrive solo l'interno.
- Il contributo di tutta la luce diffusa concentrato in una caustica.
- Normali ricostruite da un accumulo additivo quando gli strati sono più di uno: in quel caso escludi la rifrazione e tieni l'ombra.

## 6. Prova e costo

La prova verifica energia, somma di due mezze lastre, Beer senza scattering, Snell, riflessione totale, lastra piana parallela, aria esclusa e conservazione del deposito. Sulla GPU aggiungi: IOR 1 deve spegnere le caustiche e un'orbita di camera non deve cambiare la mappa.

| Voce | Costo |
|---|---|
| Tabella | 16 KiB |
| Mappa 256²: tre target, buffer e risultato | 2,4 MiB calcolati dai formati: `rgba16float` × 3, `r16float`, 12 B/texel |
| GPU, frame intero a 1080p | p95 0,05 ms per il calcolo e 0,26 ms per gli incroci, con mappa 256² in una produzione su Mac. Gli intervalli dei pass si sovrappongono: non sommarli |

## 7. Limiti

Uscita approssimata dal piano tangente, un solo rimbalzo, ricevitori piani, nessun secondo test di visibilità. I raggi secondari non vedono altre mesh. La lastra assume luce diffusa e bordi lontani: su dettagli più piccoli del cammino libero è un'approssimazione visiva.
