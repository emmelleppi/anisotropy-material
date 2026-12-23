"""Compare the dry 18" B20 crash to other takes of the same instrument."""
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


with ZipFile(sys.argv[1]) as archive:
    references = [load(archive, f'/B20/{i}.wav') for i in range(11, 16)]
target = report(references, 'Recorded')
pcm = np.frombuffer(subprocess.check_output(['node', 'scripts/render-crash.mjs']), '<f4')
actual = report([pcm], 'Hybrid')
print('Mean absolute centroid difference over 2 s:', round(np.mean(abs(actual-target))), 'Hz')

if '--export' in sys.argv:
    # Independent take, identical band limit, duration and RMS for both clips.
    clips = np.stack([references[0][:4*RATE], pcm[:4*RATE]])
    clips[:, -RATE//4:] *= np.linspace(1, 0, RATE//4)
    clips /= np.sqrt(np.mean(clips**2, axis=1, keepdims=True))
    clips *= 0.82/np.max(abs(clips))
    for name, audio in zip(('recording', 'hybrid'), clips):
        write(Path(f'public/audio/{name}.wav'), RATE, np.rint(audio*32767).astype('<i2'))
