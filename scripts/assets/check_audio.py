"""Compare dry 18" B8, B10 and B20 crashes to other takes of each instrument."""
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from scipy.io.wavfile import write
from bake_audio import centroid, load, RATE


def report(data, name):
    features = np.array([[centroid(hit, i/10) for i in range(20)] for hit in data])
    values = np.median(features, axis=0)
    print(name, 'Hz at 100 ms intervals:', values.round().astype(int))
    return values


def check(archive, folder):
    alloy = folder.split('_')[0].lower()
    references = [load(archive, f'/{folder}/{i}.wav') for i in range(11, 16)]
    target = report(references, 'Recorded')
    pcm = np.frombuffer(subprocess.check_output(['node', 'scripts/render-crash.mjs', alloy]), '<f4')
    actual = report([pcm], 'Hybrid')
    print(alloy, 'mean absolute centroid difference over 2 s:', round(np.mean(abs(actual-target))), 'Hz')
    return references[0], pcm


with ZipFile(sys.argv[1]) as archive:
    check(archive, 'B8_new')
    check(archive, 'B10')
    reference, pcm = check(archive, 'B20')

if '--export' in sys.argv:
    # Independent take, identical band limit, duration and RMS for both clips.
    clips = np.stack([reference[:4*RATE], pcm[:4*RATE]])
    clips[:, -RATE//4:] *= np.linspace(1, 0, RATE//4)
    clips /= np.sqrt(np.mean(clips**2, axis=1, keepdims=True))
    clips *= 0.82/np.max(abs(clips))
    for name, audio in zip(('recording', 'hybrid'), clips):
        write(Path(f'public/audio/{name}.wav'), RATE, np.rint(audio*32767).astype('<i2'))
    comparison = np.frombuffer(subprocess.check_output(
        ['node', 'scripts/render-crash.mjs', '--compare']), '<f4')
    assert len(comparison) == 16*RATE and np.max(abs(comparison)) <= 1
    write(Path('public/audio/surface.wav'), RATE, np.rint(comparison*32767).astype('<i2'))
