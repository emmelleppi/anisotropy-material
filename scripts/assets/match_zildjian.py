"""Fit playable Zildjian presets to authorized, local Cymbot level measurements.

The intermediate file contains relative levels only. No audio, network access
or manufacturer recording is required to reproduce the fit.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from itertools import product
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np

from match_paiste import features


SOURCE = Path('scripts/assets/zildjianLevels.json')
OUTPUT = Path('src/configurator/zildjianEQ.json')
VELOCITIES = {1: .2, 5: .55, 9: .9}


def summarize(measurements):
    """Pool the bow positions in dB, giving each of the three zones one vote."""
    catalog = []
    seen = set()
    for sku, item in sorted(measurements.items()):
        kind = item['category'].strip().split()[-1].lower()
        zones = ['edge', 'bow', 'bell'] if kind == 'ride' else ['edge']
        size = int(item['model'].split('"')[0])
        if size != item['size'] and sku != '572221':
            raise ValueError(f'Check diameter: {sku}')
        levels = {}
        for v in sorted(item['v']):
            hits = item['hits'][v]
            radii = [h['radius'] for h in hits]
            if radii != sorted(radii, reverse=True):
                raise ValueError(f'Check radii: {sku} {v}')
            groups = {zone: [] for zone in zones}
            for h in hits:
                key = tuple(h['levels'])
                if h['count'] != 1 or len(key) != 42 or min(key) < -500 or max(key) != 0 or key in seen:
                    raise ValueError(f'Invalid or repeated strike: {sku} {v}')
                seen.add(key)
                groups['bow' if h['zone'] == 'surface' else h['zone']].append(key)
            pooled = []
            for zone, strikes in groups.items():
                if not strikes:
                    if (sku, v, zone) not in {('418657', '5', 'edge'), ('175858', '1', 'bell')}:
                        raise ValueError(f'Missing {sku} {v} {zone}')
                    pooled.append([None]*42)
                else:
                    pooled.append(np.rint(np.mean(strikes, axis=0)).astype(int).tolist())
            levels[v] = dict(count=len(hits), db10=pooled)
        catalog.append(dict(id=sku, model=item['model'], link=item['link'], type=kind,
                            diameter=size, zones=zones, levels=levels))
    print(len(catalog), 'instruments,', len(seen), 'strikes')
    return catalog


def candidates(item):
    """Series priors, not measured manufacturing parameters or specimen weights."""
    name = item['model'].lower()
    kind = item['type']
    weight = {'crash': 'mediumLight', 'splash': 'light', 'ride': 'medium'}[kind]
    if any(w in name for w in ('paper thin', 'cluster', 'fast crash', 'special dry crash')):
        weight = 'extraLight'
    elif 'medium thin' in name or 'medium-thin' in name or 'crash ride' in name:
        weight = 'mediumLight'
    elif any(w in name for w in ('thin', 'light', 'sweet crash', 'a-custom crash', 'efx')):
        weight = 'light'
    elif 'mega bell' in name:
        weight = 'extraHeavy'
    alloy = 'b8' if 'i family' in name else 'brass' if 'planet z' in name else 'b20'
    bright = any(w in name for w in ('a-custom', 'z custom', 'oriental trash'))
    regular = alloy != 'b20' or bright or 'a-series' in name
    base = dict(type=kind, diameter=item['diameter'], alloy=alloy, weight=weight,
                hammerPattern='rings' if regular else 'hand',
                finish='brilliant' if bright else 'traditional')
    if 'mega bell' in name:
        base.update(bellSize=1, bellHeight=1)
    if 'k sweet' in name or 'cluster' in name:
        base.update(latheRawBell=True)
    if 'hybr' in name:
        base.update(latheCoverage='edge')
    if 'dry' in name or 'uptown' in name:
        base.update(latheTop='none')
    default = .4 if kind == 'splash' else .5
    for profile, (density, depth), cut in product(
            [default, default-.2, default+.2], [(.5, .4), (.3, .2), (.75, .65)],
            ['traditional', 'fine' if regular else 'wide']):
        yield dict(base, profile=round(profile, 2), hammerDensity=density, hammerDepth=depth,
                   latheTop=base.get('latheTop', cut), latheBottom=cut)


def render(options, zones, dynamics, corrections=None, engine=None, exclude=None):
    request = dict(candidates=options, velocities=[VELOCITIES[v] for v in dynamics],
                   zones=zones, corrections=corrections, engine=engine, exclude=exclude)
    with TemporaryDirectory() as folder:
        info = json.loads(subprocess.check_output(
            ['node', 'scripts/render-matches.mjs', folder], input=json.dumps(request).encode()))
        levels = np.array([[features(np.fromfile(Path(folder)/f'{i}-{j}.pcm', '<f4'))
                            for j in range(len(dynamics)*len(zones))] for i in range(len(info))])
    return info, levels.reshape(len(info), len(zones), len(dynamics), 6, 7)


def search(item):
    dynamics = sorted(map(int, item['levels']))
    if dynamics not in ([1, 5, 9], [5, 9]):
        raise ValueError(f"Unknown dynamics: {item['id']} {dynamics}")
    target = np.stack([item['levels'][str(v)]['db10'] for v in dynamics], axis=1).astype(float)
    target = target.reshape(len(item['zones']), len(dynamics), 6, 7)/10
    info, levels = render(list(candidates(item)), item['zones'], dynamics)
    # Reserve the middle dynamic even if there is only one harder strike.
    train = [i for i, v in enumerate(dynamics) if v != 5]
    costs = np.nanmean((levels[:, :, train]-target[:, train])**2, axis=(1, 2, 3, 4))
    return info, levels, target, np.argsort(costs, kind='stable')


def fit(item, result, used):
    info, levels, target, order = result
    # Preserve a distinct, round-trippable physical preset per SKU.
    best = next(i for i in order if info[i]['query'] not in used)
    query = info[best]['query']
    used.add(query)
    gains = np.clip(target-levels[best], -18, 18).round(1).tolist()
    eq = dict(id=item['id'], model=item['model'], query=query, hardVelocity=.9,
              softVelocity=.2 if target.shape[1] == 3 else .55)
    for zone, layers in zip(item['zones'], gains):
        curve = eq if zone == 'edge' else eq.setdefault(zone, {})
        available = len(layers) == 3 and np.isfinite(layers[0]).all()
        curve.update(hard=layers[-1], soft=layers[0] if available else layers[-1])
    return eq, info[best]['spec'], gains, target[:, -2], levels[[0, best], :, -2]


def validate(pair):
    item, (eq, spec, gains, target, dry) = pair
    _, predicted = render([spec], item['zones'], [5], [eq])
    errors = np.sqrt(np.mean((np.concatenate([dry, predicted[:, :, 0]])-target)**2, axis=(2, 3)))
    # Include the observed middle dynamic in the shipped response only
    # after measuring interpolation error on the actual runtime renderer.
    for zone, layers in zip(item['zones'], gains):
        curve = eq if zone == 'edge' else eq[zone]
        if np.isfinite(layers[-2]).all():
            curve['middle' if len(layers) == 3 else 'soft'] = layers[-2]
            if not np.isfinite(layers[0]).all():
                curve['soft'] = layers[-2]
    return errors.T


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--measurements', type=Path)
    parser.add_argument('--jobs', type=int, default=6)
    parser.add_argument('--export', action='store_true')
    args = parser.parse_args()
    if args.measurements:
        catalog = summarize(json.loads(args.measurements.read_text()))
    else:
        catalog = json.loads(SOURCE.read_text())
    used = set()
    with ThreadPoolExecutor(args.jobs) as pool:
        fitted = [fit(item, result, used) for item, result in zip(catalog, pool.map(search, catalog))]
        errors = np.concatenate(list(pool.map(validate, zip(catalog, fitted))))
    zones = np.array([zone for item in catalog for zone in item['zones']])
    for zone in ['edge', 'bow', 'bell', 'all']:
        subset = errors if zone == 'all' else errors[zones == zone]
        subset = subset[np.isfinite(subset).all(axis=1)]
        print(zone, len(subset), 'held out · mean RMS dB (base, shape, EQ)',
              np.round(subset.mean(axis=0), 2), 'improved vs shape:',
              np.sum(subset[:, 2] < subset[:, 1]))
    if args.export:
        if args.measurements:
            SOURCE.write_text(json.dumps(catalog, ensure_ascii=False)+'\n')
        OUTPUT.write_text(json.dumps([f[0] for f in fitted], allow_nan=False, ensure_ascii=False)+'\n')
        subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', SOURCE, OUTPUT], check=True)
