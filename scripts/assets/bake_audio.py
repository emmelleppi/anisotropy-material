"""Prepare mono residuals for the hybrid voice from two published ZIPs.

See public/audio/credits.txt for provenance, changes and licences.
Keep the original archives outside the repository.
"""
import io
from pathlib import Path
import sys
import warnings
from zipfile import ZipFile

import numpy as np
from scipy.io.wavfile import read, WavFileWarning
from scipy.signal import butter, resample_poly, sosfilt

RATE = 24000
LENGTH = 5 * RATE


def load(archive, suffix):
    path, = [name for name in archive.namelist() if name.endswith(suffix)]
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', WavFileWarning)
        rate, data = read(io.BytesIO(archive.read(path)))
    mono = data.mean(axis=1)
    mono /= np.max(abs(mono))
    start = max(0, np.argmax(abs(mono) > 0.02) - round(0.001 * rate))
    return resample_poly(mono[start:], RATE, rate)


def centroid(samples, start):
    frame = samples[round(start*RATE):round((start+0.1)*RATE)]
    power = abs(np.fft.rfft(frame * np.hanning(len(frame))))**2
    return np.sum(power*np.fft.rfftfreq(len(frame), 1/RATE))/power.sum()


def residual(samples, crash):
    # Leave space for the computed bending modes and remove low room rumble.
    # Preserve some of the impact's body and the recorded frequency cascade.
    high = lambda f: sosfilt(butter(3, f, 'highpass', fs=RATE, output='sos'), samples)
    y = high(900 if crash else 1450) + (1.45 if crash else 0.38) * high(205)
    y = np.pad(y[:LENGTH], (0, max(0, LENGTH-len(y))))
    y[-RATE:] *= np.linspace(1, 0, RATE)
    y /= max(np.max(abs(y)), 5*np.std(y[:RATE//2]))
    # Signed, logarithmically companded 8-bit PCM.
    return np.rint(np.sign(y)*127*np.log1p(255*abs(y))/np.log(256)).astype('i1').tobytes()


def bake(dataset, drums):
    bank = []
    with ZipFile(dataset) as archive:
        for alloy in ('B20', 'B10', 'B8_new'):
            # AKG C414, damped room. Reserve 11..15 for validation.
            takes = [load(archive, f'/{alloy}/{i}.wav') for i in range(1, 11)]
            features = np.array([[centroid(t, s) for s in (0, .1, .3, .5, 1, 1.5)] for t in takes])
            median = np.median(features, axis=0)
            pick = np.argmin(np.sum(np.log(features/median)**2, axis=1))
            print(alloy, 'median Hz', median.round(), 'take', pick+1)
            bank.append(residual(takes[pick], True))
    with ZipFile(drums) as archive:
        for name in ('Ride', 'Ride Bell', 'China', 'Crash'):
            bank.append(residual(load(archive, f' - {name} (hard).wav'), False))
    Path('public/audio/residuals.bin').write_bytes(b''.join(bank))


if __name__ == '__main__':
    bake(*sys.argv[1:])
