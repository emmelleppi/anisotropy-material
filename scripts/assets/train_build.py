"""Predict residual timbre from independent build descriptors, holding out model families."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
from zipfile import ZipFile

import numpy as np

from bake_audio import load
from match_paiste import features as spectral_levels
from match_zildjian import SOURCE, render
from measure_cymbals import DATA

MODEL = Path('src/audio/buildModel.json')
PRESETS = Path('src/configurator/buildPresets.json')
REPORT = Path('scripts/assets/buildValidation.json')
# No model for cutouts, rivets or trash-smash geometry. B8 and brass have
# too few independent families to estimate or validate separate responses.
EXCLUDED = {'248163', '268667', '348212', '407209', '169233', '360861'}
WEIGHTS = dict(extraLight=1652, light=1818, mediumLight=1983, medium=2190,
               mediumHeavy=2438, heavy=2727, extraHeavy=3100)


def unit(x):
    return round(min(1., max(0., x)), 2)


def build(item, record):
    """Freeze a physical build before looking at any recorded levels."""
    family = record['family']
    size = item['diameter']
    grams = record['grams']
    weight = min(WEIGHTS, key=lambda k: abs(WEIGHTS[k]*(size/20)**2-grams))
    regular = family.startswith(('a-', 'z-')) and 'uptown' not in family
    shiny = family.startswith(('a-custom', 'z-custom', 'fx-trash')) or family == 'k-crash-ride'
    dry = 'special-dry' in family or 'uptown' in family or 'high-definition' in family
    hybrid = 'hybrid' in family
    raw = family in ('k-sweet-crash', 'k-cluster-crash', 'k-projection-ride')
    tex = record.get('texture') or {}
    # Photos mix views of both faces. Use consistent outer periodicity only
    # as a loose cut class; a bright ring can span several tool grooves.
    pitch = tex.get('periodMm') if tex.get('agreement', 0) >= .6 else None
    cut = 'traditional'
    if pitch:
        cut = 'fine' if pitch < .7 else 'wide' if pitch > 1.3 else 'traditional'
    if 'custom-dark' in family or family.startswith('a-custom'):
        cut = 'fine'
    # Shrink contrast-based estimates toward the default. Depth is a prior:
    # even a perfectly resolved photo cannot supply a calibrated depth map.
    density, mark = .5, .4
    if 'visiblePer100cm2' in tex:
        density = .35 + .35*min(1, np.mean(tex['visiblePer100cm2'])/45)
        mark = .25 + .35*unit((tex['scaleMm']-6)/10)
    spec = dict(type=item['type'], diameter=size, weight=weight, grams=grams, alloy='b20',
                finish='brilliant' if shiny else 'traditional',
                hammerPattern='rings' if regular else 'hand',
                hammerDensity=unit(density), hammerSize=unit(mark),
                hammerDepth=.55 if dry or 'overhammered' in family or 'cluster' in family else .4,
                latheTop='none' if dry else cut, latheBottom=cut,
                latheCoverage='edge' if hybrid else 'full', latheRawBell=raw)
    if side := record.get('silhouette'):
        spec.update(profile=unit((side['bowMm']/(size*12.7)-.06)/.14),
                    bellSize=unit((side['bellMm']/(size*25.4)-.16)/.14),
                    bellHeight=unit((2*side['riseMm']/side['bellMm']-.12)/.22))
    elif 'mega-bell' in family:
        spec.update(bellSize=1, bellHeight=1)
    return spec


def ridge(x, y):
    """Multi-output linear ridge, intercept unpenalized. Missing hits are
    omitted per layer, without copying information between dynamics."""
    center = x.mean(axis=0)
    xx = x-center
    assert len(x) and np.isfinite(x).all() and np.isfinite(y).all()
    gram = np.einsum('ij,ik->jk', xx, xx)
    weights = np.linalg.solve(gram+4*np.eye(x.shape[1]), np.einsum('ij,ik->jk', xx, y))
    return np.vstack([y.mean(axis=0)-np.einsum('i,ij->j', center, weights), weights]).round(3)


def train(x, residual, groups):
    # Each fold excludes every size of a model. Use the same physical
    # renderer for all four comparisons, including the closest build.
    models = []
    estimates = np.zeros((4, *residual.shape))
    for z in range(residual.shape[1]):
        layers = []
        for d in range(3):
            y = residual[:, z, d].reshape(len(x), 42)
            present = np.isfinite(y).all(axis=1)
            layers.append(ridge(x[present], y[present]))
            for family in np.unique(groups):
                fit = (groups != family) & present
                test = groups == family
                distances = ((x[test, None]-x[fit])**2).sum(axis=-1)
                nearest = np.argmin(distances, axis=1)
                variants = [y[fit][nearest], np.tile(y[fit].mean(axis=0), (test.sum(), 1))]
                for features in [x[:, :5], x]:
                    coef = ridge(features[fit], y[fit])
                    bounds = features[groups != family]
                    bounded = features[test].clip(bounds.min(axis=0), bounds.max(axis=0))
                    variants.append(coef[0]+np.einsum('ij,jk->ik', bounded, coef[1:]))
                estimates[:, test, z, d] = np.array(variants).reshape(4, -1, 6, 7)
        models.append(np.stack(layers, axis=1).reshape(len(x[0])+1, -1).tolist())
    return dict(min=x.min(axis=0).tolist(), max=x.max(axis=0).tolist(), zones=models), np.clip(estimates, -18, 18)


def correction(zones, gains):
    eq = dict(softVelocity=.2, hardVelocity=.9)
    for zone, layers in zip(zones, gains):
        curve = eq if zone == 'edge' else eq.setdefault(zone, {})
        curve.update(zip(['soft', 'middle', 'hard'], layers.tolist()))
    return eq


def batch(options, zones, corrections=None, engine=None, exclude=None):
    def run(i):
        return render(options[i:i+8], zones, [1, 5, 9],
                      None if corrections is None else corrections[i:i+8], engine,
                      None if exclude is None else exclude[i:i+8])
    with ThreadPoolExecutor(5) as pool:
        results = list(pool.map(run, range(0, len(options), 8)))
    return [v for info, _ in results for v in info], np.concatenate([a for _, a in results])


def series(family):
    for prefix in ['k-custom', 'a-custom', 'k-constantinople']:
        if family.startswith(prefix):
            return prefix
    return family.split('-')[0]


def check_kits(paths):
    """External recording chains, unknown builds. No fitting or reference lookup."""
    for kind, zones, names in [('ride', ['bow', 'bell'], ['Ride', 'Ride Bell']),
                               ('crash', ['edge'], ['Crash'])]:
        engines = ['hybrid', 'neural', 'predictive']
        audio = np.stack([batch([dict(type=kind)], zones, engine=e)[1][0] for e in engines])
        for path in paths:
            with ZipFile(path) as archive:
                target = np.array([[spectral_levels(load(archive, f' - {name} ({force}).wav'))
                                    for force in ['soft', 'medium', 'hard']] for name in names])
            errors = np.sqrt(np.mean((audio-target)**2, axis=(-1, -2))).mean(axis=-1)
            print(path.name, zones, engines, errors.T.round(3))


def ablate(items, rows, groups, target, zones, omit):
    """Rebuild, re-render and refit without one source of physical evidence."""
    specs = []
    for item, row in zip(items, rows):
        spec = build(item, {k: v for k, v in row.items() if k not in omit})
        if 'gramsOverride' in omit:
            del spec['grams']  # retain only the nearest weight class
        specs.append(spec)
    info, dry = batch(specs, zones)
    _, predictions = train(np.array([m['build'] for m in info]), target-dry, groups)
    _, actual = batch(specs, zones, [correction(zones, gains) for gains in predictions[-1]])
    return actual


def evaluate(items, builds, verify):
    zones = items[0]['zones']
    rows = [builds[v['id']] for v in items]
    groups = np.array([r['family'] for r in rows])
    lines = np.array([series(f) for f in groups])
    specs = [build(item, row) for item, row in zip(items, rows)]
    info, dry = batch(specs, zones)
    presets = [dict(id=v['id'], model=v['model'], specimens=len(r['listings']),
                    side=bool(r.get('silhouette')), query=m['query'].replace('matched', 'predictive'))
               for v, r, m in zip(items, rows, info)]
    x = np.array([m['build'] for m in info])
    target = np.full_like(dry, np.nan)
    for i, item in enumerate(items):
        for d, key in enumerate(['1', '5', '9']):
            if key in item['levels']:
                target[i, :, d] = np.array(item['levels'][key]['db10'], float).reshape(-1, 6, 7)/10
    models, predictions = train(x, target-dry, groups)
    _, unseen = train(x, target-dry, lines)
    predictions = np.concatenate([predictions, unseen[1:]])
    corrections = [correction(zones, gains) for variant in predictions for gains in variant]
    _, rendered = batch(specs*len(predictions), zones, corrections)
    _, hybrid = batch(specs, zones, engine='hybrid')
    exclude = [[sku for sku, row in builds.items() if row['family'] == family] for family in groups]
    _, matched = batch(specs, zones, engine='matched', exclude=exclude)
    sources = ('texture', 'silhouette', 'gramsOverride')
    removed = [ablate(items, rows, groups, target, zones, omit)
               for omit in [(s,) for s in sources]+[sources]]
    scores = np.concatenate([np.stack([hybrid, dry, matched]), rendered.reshape(predictions.shape),
                             np.stack(removed)])
    rms = np.sqrt(np.mean((scores-target)**2, axis=(-1, -2)))
    results = []
    for i, item in enumerate(items):
        for j, zone in enumerate(zones):
            results.append(dict(id=item['id'], family=groups[i], series=lines[i], zone=zone,
                                errors=np.nanmean(rms[:, i, j], axis=-1).round(3).tolist()))
    if verify:
        _, shipped = batch(specs, zones, engine='predictive')
        eqs = []
        for features in x:
            values = np.einsum('i,zij->zj', np.r_[1, features], models['zones'])
            eqs.append(correction(zones, values.reshape(-1, 3, 6, 7).clip(-18, 18)))
        _, expected = batch(specs, zones, eqs)
        np.testing.assert_allclose(shipped, expected, atol=.001)
    return models, presets, results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--export', action='store_true')
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--kit', type=Path, action='append',
                        help='Only evaluate the installed model on an external kit ZIP')
    args = parser.parse_args()
    if args.kit:
        if args.export or args.verify:
            parser.error('--kit evaluates the installed model separately')
        check_kits(args.kit)
        raise SystemExit
    builds = json.loads(DATA.read_text())
    catalog = [v for v in json.loads(SOURCE.read_text()) if v['id'] not in EXCLUDED
               and builds[v['id']]['family'].split('-')[0] not in ('i', 'planet')]
    model, presets, results = {}, [], []
    for kind in ['crash', 'ride', 'splash']:
        subset = [v for v in catalog if v['type'] == kind]
        model[kind], entries, scores = evaluate(subset, builds, args.verify)
        presets.extend(entries)
        results.extend(scores)
    assert len(set(x['query'] for x in presets)) == len(presets)
    labels = ['hybrid', 'neural', 'matched', 'nearest', 'mean', 'geometry', 'full',
              'seriesMean', 'seriesGeometry', 'seriesFull', 'noTexture', 'noProfile', 'classOnly',
              'classWithoutPhotos']
    print(len(presets), 'models', len(set(r['family'] for r in results)), 'families', labels)
    for zone in ('edge', 'bow', 'bell', 'all'):
        e = np.array([r['errors'] for r in results if zone == 'all' or r['zone'] == zone])
        print(zone, len(e), e.mean(axis=0).round(3), 'wins vs Neural', (e[:, 6] < e[:, 1]).sum())
    for key, index in [('family', 6), ('series', 9)]:
        # Descriptive cluster bootstrap of paired held-out errors. Reuse
        # the same folds; uncertainty in training itself is not included.
        clusters = []
        for group in sorted(set(r[key] for r in results)):
            errors = np.array([r['errors'] for r in results if r[key] == group])
            delta = errors[:, [1, index-2, index-1]] - errors[:, [index]]
            clusters.append([*delta.sum(axis=0), len(errors)])
        n = len(clusters)
        draws = np.random.default_rng(42).integers(n, size=(10000, n))
        total = np.array(clusters)[draws].sum(axis=1)
        print(key, n, 'groups, dB gain vs Neural/mean/geometry, 95% interval',
              np.percentile(total[:, :3]/total[:, 3:], [2.5, 97.5], axis=0).round(3))
    outputs = [(MODEL, model), (PRESETS, presets), (REPORT, dict(labels=labels, results=results))]
    if args.verify:
        assert json.loads(MODEL.read_text()) == model, 'Rebuild model coefficients'
        assert json.loads(PRESETS.read_text()) == presets, 'Rebuild physical presets'
    if args.export:
        for path, data in outputs:
            path.write_text(json.dumps(data, allow_nan=False)+'\n')
        subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', MODEL, PRESETS, REPORT], check=True)
