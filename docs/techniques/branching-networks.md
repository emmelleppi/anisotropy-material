# Reti ramificate dentro un corpo animato

> **Stato: ricetta offline.** Metodo provato con script Python in una produzione. Né Forge né il template lo includono. Il riferimento numerico è in [`tests/branching-and-packing.test.mjs`](../../tests/branching-and-packing.test.mjs) e gira con `pnpm test`.

**Problema.** Radici, nervature, cavi o vasi modellati per una posa devono crescere lungo i rami e restare dentro un guscio che si muove.

## 1. Trasferimento a un nuovo guscio

Se il vecchio e il nuovo guscio condividono i vertici, sposta ogni punto interno con la media degli spostamenti dei 16 vertici più vicini, pesata con `1/d²`. Trasforma le normali con l'inversa trasposta dello Jacobiano dello stesso campo, non con lo spostamento. I pesi di skinning restano quelli della rete.

Fallo **dopo** aver costruito il grafo: la deformazione sposta le giunzioni e la saldatura per distanza non le trova più.

## 2. Tempo di arrivo

1. Un nodo per sezione del tubo, al centro dell'anello, con il suo raggio.
2. Un arco fra sezioni consecutive. Salda le giunzioni coincidenti con archi quasi nulli.
3. Peso = lunghezza / velocità, con velocità minore nei rami sottili e limitata in basso.
4. Dijkstra dalla radice. Se un nodo resta a infinito, **fermati**: è un ramo staccato.

Salva per vertice il tempo di arrivo e il vettore dal centro della sezione. Lo shader espande la sezione con `smoothstep(arrivo, arrivo + durata, tempo)`. Una distanza in linea retta accenderebbe insieme due rami vicini nello spazio e lontani lungo la rete.

## 3. Contenimento

Conta con segno gli incroci fra il guscio e una semiretta dal punto. Un valore ≥ 1 è interno, anche dove il guscio si sovrappone. Lavora in doppia precisione e indicizza i triangoli per celle della proiezione.

- Controlla la rete nella **posa finale**: guscio e rete deformati dalle stesse matrici, con crescita e pulsazione applicate.
- Controlla **solo i vertici già attivi**: quelli non cresciuti sono compressi sulla linea centrale.
- Il controllo a riposo non basta. Nella prova un punto interno a riposo esce quando il guscio si piega.

## 4. Cosa dichiara il controllo

Riporta le pose verificate e quelle no. Il risultato riguarda i vertici alle pose campionate: non copre gli istanti intermedi, i punti interni ai triangoli e gli spostamenti applicati dopo, come rilievo o film superficiale.

## 5. Prova e costo

La prova usa una forcina, un ramo staccato, un tetraedro a riposo e piegato e due gusci sovrapposti.

| Voce | Costo |
|---|---|
| Runtime | 8 byte per vertice in `float16`: vettore radiale e tempo di arrivo |
| Offline | Un controllo completo per posa. Tempo non misurato: dipende da vertici, triangoli e pose |

## 6. Alternative

Rete visibile solo in trasparenza: una texture con il tempo di arrivo sulla superficie costa molto meno. Rete procedurale: genera insieme rami e distanza, senza grafo.
