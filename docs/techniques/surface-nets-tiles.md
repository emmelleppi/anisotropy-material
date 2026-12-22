# Superficie implicita animata: Surface Nets a blocchi attivi

> **Stato: ricetta.** Metodo provato in una produzione WebGPU, non incluso nel template. Il riferimento numerico è in [`tests/surface-nets.test.mjs`](../../tests/surface-nets.test.mjs) e gira con `pnpm test`.

**Problema.** Fondere in tempo reale forme che cambiano topologia, con una mesh vera: ombre, spessori e riflessi funzionano come per ogni altra geometria.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Forma organica che si unisce e si separa, vista da vicino | Questa ricetta |
| Forma semplice a tutto schermo | Ray marching di una SDF |
| Topologia fissa | Mesh con morph o skinning |
| Forma statica | Mesh estratta una volta, offline |

## 2. Estrazione

1. **Campo.** Una distanza con segno per nodo, negativa all'interno.
2. **Vertice per cella**: media degli incroci sugli spigoli della cella.
3. **Un quad per spigolo** che cambia segno, fra le quattro celle adiacenti. Il segno del primo nodo decide il verso.
4. **Ordine stabile.** Una maschera di bit per spigolo, conteggi per blocco, somma prefissa, scrittura compatta. Con `atomicAdd` su una lista l'ordine cambia a ogni frame e con esso i pareggi di profondità.
5. **Draw indiretto.** Azzera il conteggio a ogni aggiornamento e limitalo alla capacità del buffer.

**Griglia non uniforme.** Usa un passo diverso per fascia su ogni asse, sempre in un unico reticolo rettilineo: non nascono vertici sospesi. Le differenze centrali vanno divise per la distanza reale fra i due nodi. Con un passo costante le normali si piegano dove cambia la densità.

**Facce ambigue.** Una faccia con segni a scacchiera genera quattro quad sullo stesso spigolo. Cerca queste facce, riempi l'angolo esterno meno profondo e ricontrolla i vicini a ondate, finché non ne restano. L'ordine dei gruppi di lavoro non deve cambiare il risultato.

## 3. Blocchi attivi

La griglia completa si calcola quasi tutta a vuoto. Se l'animazione è nota, si cuoce offline **dove** calcolare. Il campo resta esatto e si valuta a ogni frame.

- Una maschera per blocco (per esempio 8 × 4 × 4 nodi) e per intervallo di tempo (125 ms).
- Campiona l'intervallo molto più fitto del frame (120 Hz), **estremi inclusi** e con due campioni oltre ciascun estremo.
- Margine spaziale per tutto ciò che legge i vicini: gradienti, ancoraggio dei quad, deformazioni applicate dopo.
- Un campo che non è una vera distanza (gradiente diverso da 1) richiede un margine esplicito in nodi, non in metri.
- Quando un blocco esce dalla lista, ricalcolalo **una volta**. Altrimenti restano i valori del frame precedente.
- Con distanze in unorm16 e zero a 32768, un buffer azzerato significa **interno**: va inizializzato.

Firma la maschera con l'hash di campo, griglia e animazione. Se manca o non corrisponde, usa la griglia completa.

## 4. Prova e costo

La prova controlla: sfera chiusa (ogni spigolo in due quad, caratteristica di Eulero 2) e orientata su griglia uniforme e a fasce, errore del raggio sotto 0,012 con passo 0,1, riparazione degli spigoli a quattro quad, stessi quad nello stesso ordine con 80 blocchi su 512, e il fallimento atteso con una maschera di un altro intervallo.

Sulla GPU confronta il buffer dei quad completo con quello a blocchi, su tutta la clip e con salti avanti e indietro. Confrontare solo i pixel non basta: un quad mancante può stare sul retro.

| Voce, griglia 224 × 200 × 168 con parte alta ridotta | Misura in una produzione |
|---|---|
| Buffer con la griglia | 64,7 MiB, contro 22,1 della griglia precedente più rada |
| Campioni calcolati al picco | 721.792 a blocchi, contro 4.249.344 completi |
| Quad al picco | 72.066, con capacità 131.072 |
| Confronto fra i due percorsi | 312 pose con quad identici, 32 viste sotto la soglia |

La maschera riduce il lavoro, non la memoria. Non è disponibile una misura isolata del tempo GPU risparmiato.

## 5. Limiti

Spigoli vivi arrotondati, dettagli sotto il passo persi. La maschera vale solo per un'animazione nota: con forme guidate dall'utente serve la griglia completa o una lista costruita sulla GPU. Il campo dipende dalla scena, per questo non esiste un componente pronto.
