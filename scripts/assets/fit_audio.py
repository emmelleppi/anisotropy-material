"""Fit broad, slowly varying crash corrections. Only takes 1-10 enter the fit."""
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import butter, lfilter, sosfilt
from bake_audio import RATE, load

STEP = RATE//10
FRAMES = 36


def features(x):
    frames = x[:STEP*FRAMES].reshape(-1, STEP)
    power = abs(np.fft.rfft(frames*np.hanning(STEP)))**2
    centroids = (power * np.fft.rfftfreq(STEP, 1/RATE)).sum(axis=1)/np.maximum(1e-14,power.sum(axis=1))
    assert np.isfinite(centroids).all()
    levels = 10*np.log10(1e-12+np.mean(frames**2,axis=1))
    return centroids, levels-levels[:5].mean()


def attack_balance(x):
    # Peak high-band energy of the impact vs the subsequent opening.
    high = sosfilt(butter(4, [2500,10000], fs=RATE, btype='band', output='sos'), x[:RATE])
    energy = np.mean(high.reshape(100,-1)**2, axis=1)
    return 10*np.log10(energy[:4].max()/energy[4:].max())


def fit(archive, folder):
    alloy = folder.split('_')[0].lower()
    takes = [load(archive, f'/{folder}/{i}.wav') for i in range(1,11)]
    targets = [features(x) for x in takes]
    centroid, level = np.median(targets,axis=0)
    x = np.frombuffer(subprocess.check_output(
        ['node','scripts/render-crash.mjs',alloy,'--dry-fit']),'<f4')
    # Complementary low/high split, matching the runtime one-pole filter.
    pole = np.exp(-2*np.pi*650/RATE)
    low = lfilter([1-pole],[1,-pole],x)
    trials = np.arange(-8, 6.01, 0.125)
    candidates = np.stack([features(low+(x-low)*10**(db/20))[0] for db in trials])
    db = trials[np.argmin(abs(candidates-centroid),axis=0)]
    smooth = gaussian_filter1d(db, 1.1, mode='nearest')
    tilted = low+(x-low)*10**(np.interp(np.arange(len(x))/STEP-0.5,np.arange(FRAMES),smooth)/20)
    trim = np.clip(gaussian_filter1d(level-features(tilted)[1],1.6),-4,4)
    corrected = tilted*10**(np.interp(np.arange(len(x))/STEP-0.5,np.arange(FRAMES),trim)/20)
    balance = np.median([attack_balance(take) for take in takes])
    impact = np.clip(balance-attack_balance(corrected),-6,6)
    print(alloy, 'impact trim dB', round(impact,2), 'target attack/wash dB', round(balance,2))
    return [smooth.round(3).tolist(),trim.round(3).tolist(),[round(float(impact),3)]]


with ZipFile(sys.argv[1]) as archive:
    curves = [fit(archive,f) for f in ('B20','B10','B8_new')]
out = Path('src/audio/crashFit.json')
out.write_text(json.dumps(curves))
subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', str(out)], check=True)
