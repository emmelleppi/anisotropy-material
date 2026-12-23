"""Fit playable presets to independently recorded Paiste cymbals.

Only odd takes are used for search. Run from the repository root with a
local Salamander Drumkit Samples directory; see README for the revision.
"""
import argparse
from itertools import product
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
from scipy.io.wavfile import write

from bake_audio import RATE


# Weight classes approximate published medians of other specimens. Neither
# the mass of the recorded instrument nor the actual impact force is known.
MODELS = {
    'rude': ('crash2', {'FF': 8, 'P': 4},
             dict(type='crash', diameter=20, weight='mediumLight', taper=0,
                  latheTop='none', latheBottom='none')),
    'innovations': ('crash1', {'FF': 6, 'P': 5},
                    dict(type='crash', diameter=18, weight='light')),
    'china': ('china2', {'FF': 6},
              dict(type='china', diameter=18, weight='extraLight')),
    'splash': ('splash1', {'F': 5, 'P': 5},
               dict(type='splash', diameter=8, weight='light', hammerPattern='rings')),
}
VELOCITY = {'FF': .90, 'F': .75, 'P': .25}
OUT = Path('public/audio/paiste')


def read_hit(path):
    data = subprocess.check_output([
        'ffmpeg', '-v', 'error', '-nostdin', '-i', str(path),
        '-ar', str(RATE), '-ac', '1', '-f', 'f32le', '-'])
    x = np.frombuffer(data, '<f4')
    if not np.isfinite(x).all() or np.max(abs(x)) == 0:
        raise ValueError(f'Invalid strike: {path}')
    start = max(0, np.argmax(abs(x) > .02*np.max(abs(x))) - RATE//1000)
    return x[start:]


def features(x):
    """Relative spectral levels over time, including silence after note-off."""
    hop = RATE//100
    pcm = np.zeros(250*hop)
    pcm[:min(len(x), len(pcm))] = x[:len(pcm)]
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(pcm, (hop, 0)), 2*hop)[::hop]
    power = abs(np.fft.rfft(frames*np.hanning(2*hop)))**2
    edges = [100, 250, 500, 1000, 2000, 4000, 6000, 10000]
    bands = np.array([power[:, lo//50:hi//50].sum(axis=1)
                      for lo, hi in zip(edges, edges[1:])])
    times = [0, 6, 20, 50, 100, 180, 250]
    values = np.array([bands[:, a:b].mean(axis=1)
                       for a, b in zip(times, times[1:])])
    if not np.isfinite(values).all() or values.max() <= 0:
        raise ValueError('Missing band energy')
    return 10*np.log10(np.maximum(values/values.max(), 1e-5))


def candidates(base):
    # First candidate = specifications plus the type's default controls.
    cuts = ['none'] if base.get('latheTop') == 'none' else ['traditional', 'fine', 'wide']
    default = {'crash': .5, 'china': .35, 'splash': .4}[base['type']]
    for profile, depth, density, cut in product(
            [default, default-.2, default+.2], [.4, .2, .65], [.5, .25, .75], cuts):
        yield dict(base, alloy='b8', profile=round(profile, 2), hammerDepth=depth,
                   hammerDensity=density, latheTop=cut, latheBottom=cut)


def render(options, layers, eq=None):
    with TemporaryDirectory() as folder:
        request = dict(candidates=options, velocities=[VELOCITY[k] for k in layers], eq=eq)
        info = json.loads(subprocess.check_output(
            ['node', 'scripts/render-matches.mjs', folder], input=json.dumps(request).encode()))
        audio = [[np.fromfile(Path(folder)/f'{i}-{j}.pcm', '<f4')
                  for j in range(len(layers))] for i in range(len(options))]
        return info, audio


def export(name, clips):
    # Same gain reference, length and final fade. Preserve short synth tails.
    length = min(len(clips['real']), 4*RATE)
    waves = np.zeros((len(clips), length))
    for wave, x in zip(waves, clips.values()):
        wave[:min(len(x), length)] = x[:length]
    waves[:, -RATE//5:] *= np.linspace(1, 0, RATE//5)
    waves /= np.sqrt(np.mean(waves**2, axis=1, keepdims=True))
    waves *= .85/np.max(abs(waves))
    for key, wave in zip(clips, waves):
        write(OUT/f'{name}-{key}.wav', RATE, np.rint(wave*32767).astype('<i2'))


def match(folder, name, model, save):
    code, layers, base = model
    hits = [[read_hit(folder/f'{code}_OH_{layer}_{i}.flac') for i in range(1, count+1)]
            for layer, count in layers.items()]
    search = np.array([np.median([features(x) for x in group[::2]], axis=0)
                       for group in hits])
    info, audio = render(list(candidates(base)), layers)
    levels = np.array([[features(x) for x in pair] for pair in audio])
    # A single physical preset must work across all dynamics.
    best = int(np.argmin(np.mean((levels-search)**2, axis=(1, 2, 3))))
    spec = info[best]['spec']
    print(name, len(info), 'candidates', info[best]['query'])
    # Estimate only the residual left after fitting the physical controls.
    # The China has a single dynamic; reuse that response for softer hits.
    gains = np.clip(search-levels[best], -18, 18).round(2).tolist()
    eq = dict(id=name, query=info[best]['query'], hardVelocity=VELOCITY[next(iter(layers))],
              hard=gains[0], soft=gains[-1])
    _, calibrated = render([spec], layers, eq)
    result = dict(query=info[best]['query'], grams=info[best]['grams'],
                  profile=spec['profile'], density=spec['hammerDensity'],
                  depth=spec['hammerDepth'], cut=spec['latheTop'], layers={})
    for j, layer in enumerate(layers):
        test = np.array([features(x) for x in hits[j][1::2]])
        matched = calibrated[0][j]
        errors = [np.sqrt(np.mean((test-v)**2)) for v in
                  (levels[0, j], levels[best, j], features(matched))]
        print(' ', layer, len(test), 'held out · RMS dB', np.round(errors, 2))
        result['layers'][layer] = dict(velocity=round(VELOCITY[layer]*100),
                                       count=len(test), errors=np.round(errors, 2).tolist())
        if save:
            export(f'{name}-{layer}', dict(real=hits[j][1], base=audio[0][j],
                                           shape=audio[best][j], match=matched))
    return result, eq


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('samples', type=Path)
    parser.add_argument('--export', action='store_true')
    args = parser.parse_args()
    if args.export:
        OUT.mkdir(exist_ok=True, parents=True)
    data = {k: match(args.samples, k, v, args.export) for k, v in MODELS.items()}
    if args.export:
        (OUT/'matches.json').write_text(json.dumps({k:v[0] for k,v in data.items()}, indent=2)+'\n')
        path = Path('src/configurator/matchEQ.json')
        path.write_text(json.dumps([v[1] for v in data.values()]))
        subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', path], check=True)
