# Corpo morbido afferrabile e tracce di contatto

> **Stato: ricetta.** Metodo provato in una produzione, non incluso nel template. Il riferimento numerico, con una barra di 120 tetraedri, è in [`tests/xpbd-contacts.test.mjs`](../../tests/xpbd-contacts.test.mjs) e gira con `pnpm test`.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Un corpo da afferrare e lanciare, fino a qualche migliaio di tetraedri | XPBD su CPU, un vincolo alla volta |
| Molti corpi o decine di migliaia di vincoli | XPBD su GPU con vincoli colorati |
| Oggetti rigidi | Motore di corpi rigidi |
| Rimbalzo secondario di un'animazione | Molle Verlet ([`05`](../context/05-gpgpu-simulations-animation.md)) |

## 2. Dati

Una **gabbia** di tetraedri semplice e la mesh visibile legata con pesi baricentrici. Il nodo `tetrahedralize` di Forge produce la gabbia. Conserva nel file l'hash della mesh: gabbia e mesh di versioni diverse si combinano senza errori e si vedono male.

- **Massa**: un quarto del volume di ogni tetraedro a ciascun vertice, normalizzata sulla media e limitata a 0,7–1,6. Senza limite i tetraedri minuscoli diventano instabili.
- **Spessore**: i percorsi si cuociono a riposo e si trasformano col gradiente di deformazione della cella.

## 3. Passo

Passo **fisso** `h = 1/360 s`, un'iterazione per vincolo, con un accumulatore del tempo residuo e un tetto di 50 ms per frame. Una scheda rimasta in pausa non deve recuperare dieci secondi.

```text
1. velocità = (p - vecchia) · (1 - smorzamento);  vecchia = p;  p += velocità + g h²
2. lunghezze:  Δ = (1 - L0/L) / (wa + wb + α/h²)              α = cedevolezza
3. auto-collisione, ogni 3 passi, su griglia con hash
4. volumi:     Δ = (V0 - V) / Σ w |∇V|²  ·  k                  k = 1 se V < 0,25 V0, altrimenti 0,2
5. pareti:     p al limite, velocità normale per il rimbalzo, tangente per l'attrito
6. limite di spostamento per passo (4 cm)
```

- `α/h²`: senza la divisione la rigidezza cambia col passo.
- **Volume in due regimi**: morbido di norma, rigido vicino all'inversione. È ciò che riapre un corpo schiacciato.
- **Auto-collisione**: ignora le coppie già vicine a riposo.
- **Riposo**: confronta le posizioni a distanza di un numero fisso di passi. Dopo alcune finestre ferme sospendi tutto.

## 4. Presa e lancio

- Scegli il triangolo colpito e poi il vertice vicino, con tolleranza maggiore al tocco (7 cm contro 2,5).
- La forza cala con la distanza **a riposo** dal punto afferrato, non con quella attuale: una mano vicina al busto non deve trascinarlo.
- Muovi il bersaglio sul piano parallelo allo schermo alla profondità iniziale. Limita la correzione per passo.
- Misura la velocità di rilascio con un filtro da 45 ms, **prima** di limitare il bersaglio alla stanza. Poi limita l'impulso.
- Rilascia anche su `pointercancel`, `lostpointercapture`, `blur` e cambio di visibilità.

## 5. Tracce dei contatti

Non accumulare in una texture: dipenderebbe dagli fps e non si potrebbe tornare indietro. Conserva gli **eventi** (piano, posizione, istante, raggio, forza, direzione, durata) in un buffer circolare, per esempio 512 voci. L'età è `tempo - nascita`: espansione, scorrimento e asciugatura sono funzioni pure del clock.

- **Unisci** i contatti vicini e recenti tenendo il più forte. Altrimenti un corpo che striscia riempie subito il buffer.
- **Atlante `rg8unorm`**, un riquadro per parete: spessore in R, umidità in G, blending `max`. Il risultato non dipende dall'ordine.
- **Nessun lavoro a secco**: oltre l'ultima scadenza esegui un solo pass di pulizia e poi salta il disegno.
- **Saturazione**: si sovrascrive la voce più vecchia. Una scomparsa improvvisa si nota: dimensiona la capacità su contatti al secondo × durata.

## 6. Prova e costo

La prova controlla: stesse posizioni a 30 e 120 fps, sei lanci consecutivi entro la stanza, volume entro il 5% e nessuna inversione a riposo, recupero da uno schiacciamento al 5%, impulso limitato, reset completo, buffer pieno, unione e asciugatura.

| Voce | Costo |
|---|---|
| CPU, barra della prova | 0,26 ms per frame a 60 fps (6 passi), 63 vertici, 120 tetraedri, 238 spigoli, Node su Mac. Codice di prova con allocazioni: in un progetto usa typed array e nessuna allocazione |
| Crescita | Lineare in spigoli e tetraedri |
| Tracce, 512 voci | 20 KiB di eventi. Atlante 3 × 2 da 768 px: 6,75 MiB; da 448 px: 2,3 MiB |

Non è disponibile una misura isolata su telefono, né una prova termica.

## 7. Limiti

Un'iterazione per passo lascia possibili compenetrazioni nei casi estremi. Durante un impatto il volume può scendere per qualche decina di millisecondi. Le pareti sono piani: ostacoli concavi richiedono altri test. Le tracce vivono solo su superfici piane mappate nell'atlante.
