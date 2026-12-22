# Tecniche opzionali

Ricette per problemi specifici. Il template **non le include**: niente codice nel bundle, nessuna dipendenza. Leggi solo quella che serve al progetto. Ogni ricetta indica quando evitarla, costo, limiti e una prova con dati sintetici che gira con `pnpm test`.

| Ricetta | Quando serve | Prova |
|---|---|---|
| [`animated-thickness-pca.md`](animated-thickness-pca.md) | Mesh traslucida con animazione nota | `animated-thickness-pca.test.mjs` |
| [`volume-optics.md`](volume-optics.md) | Liquidi torbidi, ombre colorate, caustiche | `volume-optics.test.mjs` |
| [`surface-nets-tiles.md`](surface-nets-tiles.md) | Forme che si fondono e cambiano topologia | `surface-nets.test.mjs` |
| [`film-and-inside-view.md`](film-and-inside-view.md) | Velo con inerzia, camera dentro un volume | `film-and-inside-view.test.mjs` |
| [`xpbd-soft-body.md`](xpbd-soft-body.md) | Corpo morbido da afferrare, tracce che si asciugano | `xpbd-contacts.test.mjs` |
| [`branching-networks.md`](branching-networks.md) | Rami, vasi o cavi che crescono dentro un corpo | `branching-and-packing.test.mjs` |
| [`packed-surface-textures.md`](packed-surface-textures.md) | Poche superfici grandi e memoria GPU limitata | `branching-and-packing.test.mjs` |
| [`screen-traced-light.md`](screen-traced-light.md) | Riflessi e rimbalzo di oggetti in movimento | `screen-traced-light.test.mjs` |

I test sono riferimenti numerici su CPU: verificano le formule, non uno shader. I costi citati vengono da una produzione su Mac e vanno rimisurati nel progetto.
