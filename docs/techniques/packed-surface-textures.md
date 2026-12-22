# Texture di superficie accorpate con mip nativi

> **Stato: ricetta.** Metodo provato in una produzione WebGPU. Il loader del template usa già KTX2 e Basis tramite Three.js: parti da lì. Il riferimento numerico è in [`tests/branching-and-packing.test.mjs`](../../tests/branching-and-packing.test.mjs) e gira con `pnpm test`.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Asset generici, molti dispositivi | KTX2 con Basis (`docs/context/02`) |
| Poche superfici grandi, colore quasi costante, controllo dei singoli canali | Questa ricetta |
| Texture piccole o uniche | WebP e mip generati |

## 2. Accorpamento

| Mappa | R | G | B | Formato |
|---|---|---|---|---|
| `base` | luminosità | AO | umidità o metallo esposto | ASTC 8×8 |
| `nr` | normale X | normale Y | roughness | ASTC 4×4 |

- La tinta costante sta nello shader: `colore = tinta · luminosità`.
- `Z = sqrt(max(0, 1 - X² - Y²))`. Con 8 bit per canale l'errore resta sotto 0,012 rad fino a 0,9 rad di inclinazione. La compressione ASTC aggiunge il suo.
- Le normali chiedono più bit dei canali scalari: per questo 4×4 e 8×8.
- Tutto in `unorm` lineare. Niente sRGB su canali di dati.
- Superfici simili nello stesso `texture_2d_array`: un solo binding.

## 3. Geometria e shader da un solo layout

Dimensioni della stanza, posizioni delle lampade e delle fughe servono sia allo script che crea la mesh sia allo shader. Tienile in un JSON e **genera** il file WGSL o TS da quello. Due copie scritte a mano divergono alla prima modifica.

## 4. Mip e download

- **Genera i mip offline** fino a 1 × 1. Per le normali: media, rinormalizza e alza la roughness con la varianza persa.
- **ASTC in KTX2 senza supercompressione**: ogni livello si carica con `writeTexture`. Sotto la dimensione del blocco la copia misura comunque un blocco intero.
- **Alternativa WebP senza perdita**: tutta la catena in un'immagine alta `2h - 1`. Decodifica con `colorSpaceConversion: 'none'`.
- Scegli **un solo set** prima del download: `texture-compression-astc` se presente, altrimenti WebP; 1K o 2K secondo il profilo.
- Verifica formato, lati, livelli e lunghezze prima dell'upload, e distruggi la texture se qualcosa fallisce.

## 5. Prova e costo

La prova ricava i byte GPU dalla dimensione dei blocchi e coincide con i valori misurati per tre materiali:

| Set | Download 2K | GPU 2K | Download 1K | GPU 1K |
|---|---:|---:|---:|---:|
| 9 WebP separate | 28,3 MB | 192 MiB | 7,8 MB | 48 MiB |
| 6 WebP accorpate | 31,5 MB | 128 MiB | 8,6 MB | 32 MiB |
| 6 KTX2 ASTC | 21,0 MB | 20 MiB | 5,2 MB | 5 MiB |

Accorpare i WebP riduce la memoria ma **aumenta il download**: canali diversi nella stessa immagine si comprimono peggio. Rete e GPU vanno misurate separatamente.

Nella stessa produzione lo scarto medio dell'immagine finale rispetto alle nove mappe era 0,64–0,79 livelli su 255, p99 ≤ 5.

## 6. Limiti

ASTC è comune su telefoni e Apple Silicon, raro sulle GPU desktop dedicate, che ricevono quindi il set WebP più pesante in memoria. Per quelle valuta BC7 o Basis. La tinta costante non funziona con materiali multicolore.
