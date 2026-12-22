# Inerzia di un film liquido e vista dall'interno

> **Stato: ricetta.** Metodo provato in una produzione WebGPU, non incluso nel template. Il riferimento numerico è in [`tests/film-and-inside-view.test.mjs`](../../tests/film-and-inside-view.test.mjs) e gira con `pnpm test`.

Due tecniche indipendenti: un velo che resta indietro rispetto a un corpo animato, e una camera immersa in un volume.

## 1. Film che segue un'animazione

| Caso | Scelta |
|---|---|
| Clip nota: velo, stoffa pesante, gelatina attaccata a un osso | Questa ricetta, calcolata una volta al caricamento |
| Movimento guidato dall'utente | `SecondOrderDynamics` aggiornato dal clock |
| Gocce che si staccano, contatti | Simulazione vera |

Per ogni giunto e per ogni chiave della clip:

```text
a       = accelerazione del giunto, differenze seconde sulle posizioni
forza   = gravità - a
target  = limite · forza / sqrt((g · limite / statico)² + |forza|²)
offset  = smorzamento critico verso target, soluzione esatta sul passo
```

`statico` è lo spostamento a 1 g (8 mm), `limite` il massimo (18 mm). La forma satura senza un clamp visibile.

- **Soluzione esatta**: un passo da 100 ms coincide con 50 da 2 ms. Nessuna dipendenza dagli fps.
- **Taglio del loop**: prima e ultima chiave hanno accelerazione 0. Derivare attraverso il salto produce uno strappo.
- **Ciclo**: fai assestare il film per un periodo, poi ripeti il secondo.
- **Riproduzione**: si interpolano le chiavi. Seek, pausa e riavvolgimento danno sempre lo stesso valore, e la posa precedente è disponibile per la TRAA.
- **Riferimento del giunto**: togli stiramenti e compressioni con l'iterazione polare `R ← (R + R⁻ᵀ) / 2`. Con un asse schiacciato all'11% servono 6 passi: con 3 l'errore è ancora 0,3.
- **Fase delle colature**: calcola il modulo in doppia precisione sulla CPU, prima dell'upload in f32.

## 2. Camera agganciata a un giunto

Usa la trasformazione completa per la **posizione** dell'occhio e quella polare per lo **sguardo**, altrimenti la compressione del corpo schiaccia l'inclinazione. L'input dell'utente si somma come rotazione su una camera separata: tornando alla vista esterna, l'orbita è dove era stata lasciata. Con `prefers-reduced-motion` ferma flusso e inerzia.

## 3. Quanto liquido c'è davanti all'occhio

1. Disegna i volumi con blending `min`, depth test spento e culling spento. Un canale per la prima faccia fronte e uno per la prima faccia retro di ciascun volume.
2. Se la prima faccia retro viene **prima** della prima fronte, l'occhio è dentro quel volume.
3. Unisci due volumi solo se gli intervalli si sovrappongono. Se fra loro c'è aria, fermati alla prima uscita.
4. Senza uscita, o se è oltre la stanza, usa la profondità della stanza.

Da questa profondità si ricavano la normale dell'interfaccia (differenze a raggio angolare fisso), la rifrazione della scena già disegnata e il colore per spessore ([ottica di un volume](volume-optics.md)).

- **Bordi**: il raggio rifratto può uscire dall'immagine. Sfuma verso la luce diffusa negli ultimi 4% dell'immagine, mai un clamp: stirerebbe i pixel di bordo.
- **Particelle**: posizioni relative all'occhio ma con assi del mondo. Girando lo sguardo se ne vedono altre, avanzando non finiscono mai. Sono funzioni del tempo, senza stato da azzerare.
- **Dissolvenza vicino all'uscita**, altrimenti le particelle si tagliano contro la superficie.

## 4. Prova e costo

La prova copre: indipendenza dai sottopassi, riposo e saturazione, taglio del loop, lettura avanti e indietro, iterazione polare, casi degli intervalli e bordo della rifrazione. Sulla GPU verifica che entrare e uscire dalla vista restituisca la stessa immagine esterna e lasci invariato il numero di risorse.

| Voce | Costo |
|---|---|
| Film | 12 byte per giunto e per chiave (24 durante il calcolo). A runtime, un'interpolazione per giunto |
| Vista interna a 1080p | 14,1 MiB calcolati dai formati: intervalli e profondità a 1/3, mezzo a 1/2, uscita a piena risoluzione in `rg11b10ufloat` |
| GPU | Dipende da quanto il volume copre lo schermo. Non esiste una misura isolata: rilevala con `pnpm bench` nel tuo progetto |

Crea i target alla prima richiesta della vista, non al boot.

## 5. Limiti

Il film non conserva la massa e non conosce i contatti. Gli intervalli gestiscono due volumi e la prima uscita: forme molto ripiegate richiedono depth peeling. La rifrazione vede solo ciò che è sullo schermo.
