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
from scipy.ndimage import median_filter, uniform_filter1d
from scipy.signal import butter, resample_poly, sosfilt, stft, istft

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


def encode(y):
    assert np.isfinite(y).all() and np.max(abs(y)) <= 1
    return np.rint(np.sign(y)*127*np.log1p(255*abs(y))/np.log(256)).astype('i1').tobytes()


def decompose(samples, crash):
    # Keep the attack separate. Persistent, narrow spectral peaks become the
    # pitchable tonal layer. Store only time-varying band powers for the wash.
    y = sosfilt(butter(3, 110 if crash else 350, 'highpass', fs=RATE, output='sos'), samples)
    y = np.pad(y[:LENGTH], (0, max(0, LENGTH-len(y))))
    y[-RATE:] *= np.linspace(1, 0, RATE)
    y /= max(np.max(abs(y)), 5*np.std(y[:RATE//2]))
    _, _, z = stft(y, nperseg=2048, noverlap=1536)
    power = abs(z)**2
    peak = median_filter(power, size=(1, 5))
    floor = median_filter(power, size=(15, 1))
    mask = peak / (peak + floor + 1e-14)
    _, tone = istft(z*np.sqrt(mask), nperseg=2048, noverlap=1536)
    _, wash = istft(z*np.sqrt(1-mask), nperseg=2048, noverlap=1536)
    # One RMS magnitude per four positive FFT bins every 256 samples.
    # Half-overlapped sine windows have unit summed squared gain.
    padded = np.pad(wash[:LENGTH], (256, 512))
    blocks = np.lib.stride_tricks.sliding_window_view(padded, 512)[::256]
    bins = np.fft.rfft(blocks*np.sin(np.pi*np.arange(512)/512), axis=1)[:,1:]
    bands = (abs(bins.reshape(-1, 64, 4))**2).mean(axis=2)
    # Running sums may undershoot zero by roundoff in the padded silence.
    magnitudes = np.sqrt(2*np.maximum(0,uniform_filter1d(bands, 3, axis=0)))/512
    assert magnitudes.shape == (470, 64)
    return y[:1440], tone[:LENGTH], magnitudes


def residual(samples, crash):
    return b''.join(encode(layer) for layer in decompose(samples, crash))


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
        for force in ('hard', 'soft'):
            for name in ('Ride', 'Ride Bell', 'China', 'Crash', 'Open Hat'):
                bank.append(residual(load(archive, f' - {name} ({force}).wav'), False))
    Path('public/audio/residuals.bin').write_bytes(b'CYM2' + b''.join(bank))


if __name__ == '__main__':
    bake(*sys.argv[1:])
