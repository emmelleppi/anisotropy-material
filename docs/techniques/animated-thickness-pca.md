# Spessore direzionale animato: PCA su ancoraggi

> **Stato: ricetta sperimentale.** Descrive un layout di byte provato in una produzione, non un formato pubblico né un loader del template. Il riferimento scalare è in [`tests/animated-thickness-pca.test.mjs`](../../tests/animated-thickness-pca.test.mjs) e gira con `pnpm test`.

**Problema.** Una mesh traslucida e animata ha bisogno di sapere quanta materia attraversa la luce, in ogni posa. Un bake statico vale solo per la posa in cui è stato calcolato. Salvare sei spessori per vertice e per frame costa centinaia di MB.

**Idea.** Si cuociono i valori solo su pochi vertici campione (*ancoraggi*), si comprime la loro storia temporale con una PCA e si interpolano gli ancoraggi sui vertici con tre pesi fissi.

## 1. Quando usarla

| Caso | Scelta |
|---|---|
| Clip nota in anticipo, mesh chiusa, traslucenza vista da più lati | Questa ricetta |
| Mesh rigida o quasi | Bake statico `dthP` / `dthN` di Forge |
| Clip breve, pochi vertici | Attributi per vertice in una texture animata (VAT), senza PCA |
| Deformazione simulata, non nota in anticipo | Gabbia a riposo con percorsi trasformati dal gradiente di deformazione |
| Serve solo lo spessore verso la camera | Profondità retro meno profondità fronte, in screen space |

## 2. Cosa esiste oggi in Forge

| Funzione | Stato |
|---|---|
| `hero-bake`: `daoP`, `daoN`, `ao`, `thickness` in `_PACK0` / `_PACK1` | Preset CLI. Contiene **uno** spessore scalare; `dao*` è visibilità |
| Nodo `bake-dir-thickness`: sei spessori `dthP` / `dthN`, una posa | Disponibile nei grafi (`--graph`), senza preset CLI dedicato |
| Campionamento di pose animate, ancoraggi, PCA, payload | Solo sperimentato, con script Python esterni a Forge |
| Percorsi e visibilità verso luci ad area | Solo sperimentato, con shader Forge modificati |

Prima di usare la modalità **All material** (`total`) verifica la tua versione con il caso analitico: raggio +X da `x = 0`, materia in `[1,4]` e `[3,6]` cm, portata 8 cm. Il risultato corretto è l'unione dei due tratti, 5 cm (`5/8`). Alcune versioni sbagliano con solidi sovrapposti o raggi che cadono su spigoli condivisi.

## 3. Dati di ingresso e coordinate

- **Mesh** chiusa e orientata in modo coerente, triangoli e skinning fissi per tutta la clip.
- **Pose** campionate a passo costante `rate`. Matrici di skinning finali: valuta la gerarchia prima di comprimere, non interpolare risultati già compressi.
- **Assi**: `+X, +Y, +Z, -X, -Y, -Z` nel riferimento **polare dell'osso dominante**. Dalla matrice posata `M = U Σ Vᵀ` si prende `R = U Vᵀ`, senza scala né shear. Rifiuta `det(R) < 0`.
- **Verso**: il valore `+X` è la materia incontrata partendo dalla superficie e viaggiando verso `+X`. L'origine rientra di un piccolo `bias` lungo la normale.
- **Runtime**: `dirLocal = transpose(R) * dirWorld`, con `dirWorld` normalizzata e rivolta nel verso di marcia. Per la luce è la direzione verso la luce; per la vista è il raggio rifratto che entra nel corpo.
- **Unità**: metri nella posa mondo del bake. Una scala uniforme `s` del modello moltiplica le distanze per `s`; una scala non uniforme richiede un nuovo bake.
- **Luci**: percorsi e visibilità verso lampade valgono solo per quelle lampade, in quelle posizioni, con il modello in quel punto. Le sei direzioni seguono invece l'osso.

Gli ancoraggi si scelgono con distanza geodetica più una penalità sulla differenza di normale. Ogni vertice usa solo ancoraggi con lo **stesso osso dominante** e nella stessa componente connessa, altrimenti si mescolano assi diversi.

## 4. Codifica

Tre PCA separate, così un segnale quasi binario non consuma i modi di quelli morbidi:

| Canali | Gruppo | Contenuto | Spazio |
|---|---|---|---|
| 0–5 | 0 | Sei spessori, metri | radice |
| 6–8 | 1 | Percorsi verso tre lampade, metri | radice |
| 9–11 | 1 | Visibilità delle stesse lampade | lineare |
| 12 | 2 | Apertura ambiente | lineare |

Per ogni canale, con `min` e `max` su tutte le pose:

```text
v = (d - min) / (max - min);   s = sqrt(v) per le distanze, s = v per le frazioni
s(frame) ≈ mean + Σ_m coeff[frame, m] * basis[m]
```

`mean` è unorm16. Ogni `basis[m]` è quantizzata in i8 fra −127 e 127 e la sua scala viene **assorbita nei coefficienti** f32.

L'apertura ambiente è `sum(visibilità dei sei coni) / 3`, calcolata prima della PCA. Il divisore 3 vale perché ogni coppia opposta di quei coni copre l'emisfero esterno. Non è una media generica di sei misure.

Layout little-endian, sezioni allineate a 4 byte, `V` vertici, `A` ancoraggi, `C = 13`, `K` modi, `F` chiavi, `G = 3` gruppi:

| Sezione | Tipo | Forma |
|---|---|---|
| `mapping` | u32 | `V × 2` |
| `mean` | u16 | `A × C` |
| `basis` | i8 | `K × A × C` |
| `coefficients` | f32 | `F × G × K` |
| `ranges` | f32 | `2 × C`, prima i minimi |

```text
mapping[0] = id0 | id1 << 16
mapping[1] = id2 | w0 << 16 | w1 << 24        w2 = 255 - w0 - w1
```

I pesi interi sommano sempre a 255 (metodo del resto maggiore). Con ID a 16 bit, `A ≤ 65536`. Lo shader sotto legge le basi i8 a parole di 32 bit: richiede `A` multiplo di 4.

## 5. Decodifica

1. **Tempo → chiavi.** La parte iniziale usa `time * rate`. Il ciclo distribuisce `loop` intervalli sul periodo esatto; l'ultima chiave si interpola con la **prima del ciclo**.
2. **Interpola i coefficienti** fra le due chiavi, non le distanze decodificate.
3. **Per ancoraggio e canale**: `s = clamp(mean + Σ coeff * basis, 0, 1)`, poi `d = min + (max - min) * (s² per le distanze, s per le frazioni)`.
4. **Per vertice**: `Σ (w[i] / 255) * d[id[i]]`.
5. **Clamp fisico** a `[0,1]` delle sole frazioni, **dopo** la somma. L'apertura di un ancoraggio può superare 1.

### Esempio sintetico

Un vertice, quattro ancoraggi, un modo per gruppo, due chiavi. Le celle non elencate valgono 0.

```text
mapping      = [65536, 1714618370]        → id (0, 1, 2), pesi (51, 102, 102)
mean         = ancoraggio 1, canale 0: 65535
basis        = canale 0: (2, -1, 1)   canale 6: (2, 4, 0)   canale 9: (2, 4, 0)   canale 12: (3, 1, 0)
min..max     = canale 0: 0..2   canale 6: 1..5   canale 9: 0..1   canale 12: 0..2
coefficienti = chiave 0: (0, 0, 0)        chiave 1: (0.5, 0.25, 1)
```

| Frazione | Canale 0 | Canale 6 | Canale 9 | Canale 12 |
|---|---|---|---|---|
| 0 | 0,8 | 1 | 0 | 0 |
| 0,5 | 0,6 | 1,45 | 0,25 | 0,8 |
| 1 | 0,8 | 2,8 | 0,5 | 1 |

Due righe smascherano gli errori comuni. A 0,5 il canale 0 vale 0,6: interpolare le distanze decodificate darebbe 0,8. Sempre a 0,5 il canale 12 vale 0,8: un clamp anticipato darebbe 0,6.

### WGSL di riferimento

Un'invocazione per valore. Va eseguito solo quando cambia il tempo.

```wgsl
const CHANNELS = 13u;
@group(0) @binding(0) var<storage, read> means: array<u32>;
@group(0) @binding(1) var<storage, read> basis: array<i32>;
@group(0) @binding(2) var<storage, read> coefficients: array<f32>; // 3 gruppi × K, già interpolati
@group(0) @binding(3) var<storage, read> ranges: array<f32>;
@group(0) @binding(4) var<storage, read_write> fields: array<f32>; // A × 13

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let cells = arrayLength(&fields);
  let i = gid.x;
  if (i >= cells) { return; }
  let c = i % CHANNELS;
  let modes = arrayLength(&coefficients) / 3u;
  let first = (c / 6u) * modes;
  var sum = unpack2x16unorm(means[i / 2u])[i % 2u];
  for (var m = 0u; m < modes; m++) {
    // extractBits su i32 estende il segno del byte.
    let word = basis[(m * cells + i) / 4u];
    sum += coefficients[first + m] * f32(extractBits(word, 8u * (i % 4u), 8u));
  }
  let s = saturate(sum);
  fields[i] = mix(ranges[c], ranges[CHANNELS + c], select(s * s, s, c >= 9u));
}
```

Nel vertex shader si leggono `mapping` e tre ancoraggi di `fields`, poi si valuta la direzione con pesi quadratici (somma 1 se `d` è normalizzata):

```wgsl
let d = transpose(R) * dirWorld;
let path = dot(select(negative, positive, d >= vec3f(0)), d * d);
```

Con Three.js l'equivalente è `evaluate6AxisNode(neg, pos, dirLocal, true)` in `tsl/commonNodes.ts`. Il quarto argomento conta: il default usa pesi lineari.

## 6. CPU e WebGL2

WebGL2 non ha storage buffer. La stessa ricostruzione gira su CPU: si scrive `fields` in un `Float32Array`, si carica in una texture `RGBA32F` e il vertex shader la legge con `texelFetch`, senza filtro. `mapping` diventa un attributo intero `uvec2`. Provato in WebGL2 puro: stessi risultati entro `2e-6`. Con i dati della tabella sotto la ricostruzione CPU richiede circa 0,7 ms su Apple M4 Max; su mobile va misurata. L'integrazione nei nodi TSL resta da provare.

## 7. Costi

| Voce | Formula | `V` 50.000, `A` 1.600, `K` 24, `F` 568 |
|---|---|---|
| Dati decodificati | `8V + 2AC + KAC + 12FK + 8C` | 1,10 MB |
| Solo pesi e ID | `8V` | 0,40 MB |
| Buffer ricostruito | `4AC` | 83 KB |
| Upload per frame | `12K` | 288 byte |
| Lavoro per frame | `KAC` somme e prodotti | 499.200, 325 gruppi da 64 |
| Alternativa senza PCA né ancoraggi, u16 | `2VCF` | 738 MB |

I coefficienti restano in RAM: sulla GPU servono solo quelli del frame. Dopo la compressione gzip conta il download, non la memoria.

## 8. Limiti

- **Sei direzioni.** Un dettaglio sottile fra due assi si perde. Due raggi distanti pochi gradi possono risultare nell'ordine sbagliato anche con valori esatti sugli assi. Più ancoraggi o più modi non recuperano una direzione mai misurata.
- **Visibilità delle lampade.** Bordi netti che si spostano si comprimono male. Nella produzione di origine (misure storiche, portata 1,26 m, vertici esclusi dal fitting) l'errore RMS era 9,3 mm sugli spessori e 7,9 mm sui percorsi, ma 0,16 sulla visibilità con p95 0,38. Usala per luce morbida, non per ombre nitide.
- **Clip fissa.** Blend, IK o nuove pose invalidano i dati.
- **Mesh aperte.** «Dentro» non è definito e lo spessore perde significato.

## 9. Controlli

**Prima di allocare**: versione nota; `V`, `A`, `K`, `F` interi positivi entro limiti scelti dal progetto; dimensioni calcolate dalle forme e uguali a quelle dichiarate; sezioni allineate, dentro il file e non sovrapposte; `4AC` e le sezioni entro `maxStorageBufferBindingSize`; `ceil(AC / 64)` entro `maxComputeWorkgroupsPerDimension`.

**Dopo la decompressione**: hash, ogni ID `< A`, ogni `w0 + w1 ≤ 255`, coefficienti e range finiti, `max ≥ min`. Un ID errato non genera errori in WGSL: legge un altro valore.

**CPU contro GPU**: confronta tutti i canali a tempi fra due chiavi, compresa la chiusura del ciclo. L'arrotondamento f32 sta sotto `1e-5` in metri con questi range.

**Errore di quantizzazione**, prima del clamp: `|Δs| ≤ 1/131070 + ½ Σ|coeff_m|`. Sulle distanze diventa circa `2 · (max - min) · s · |Δs|`.

**Errore di modello**: misuralo a parte, su vertici esclusi sia dagli ancoraggi sia dal fitting, per canale, con RMS e p95.

## 10. Bake statico v1: decodifica i range

Vale per ogni GLB con `extras.assetManifest`, anche senza animazione. Con `encoded: true` l'attributo contiene valori `0..1` da riportare nel range del suo layer:

```text
valore = range.min + raw * (range.max - range.min)
```

Nel template lo fanno `manifestLayerNode` (TSL) e `decodeManifestLayer` (CPU): vedi [contesto 09, § 3.1](../context/09-forge-asset-pipeline.md).

- Nei pack i layer sono scalari e si chiamano `daoP.x`, `daoP.y`, `daoP.z`, `ao`, non `daoP`. Il canale è `vertexAttribute.component`.
- `daoP` e `daoN` hanno **range diversi**. Decodificali prima di combinarli in `evaluate6AxisNode`, altrimenti la visibilità salta quando la luce cambia lato.
- `thickness`, `dthP` e `dthN` partono da frazioni della portata scelta nel bake (`maxDistance × diagonale`), poi passano dalle **Output adjustments** del nodo. Di default `thickness` ha gamma 1,4 e `daoP` / `daoN` gamma 3; `dthP` / `dthN` restano lineari.
- Il manifest v1 non contiene né la portata né la gamma. Per avere metri conservale a parte e inverti la curva, oppure cuoci con gamma 1.
- `GLTFLoader` ripulisce i nomi dei nodi (`part one.L` → `part_oneL`): usa `GltfAssetLoader.findManifestMesh`, non l'uguaglianza con `mesh.name`.
