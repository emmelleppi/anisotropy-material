"""Compare dry 18" B8, B10 and B20 crashes to other takes of each instrument."""
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from scipy.io.wavfile import write
from scipy.signal import butter, find_peaks, sosfilt, welch
from scipy.ndimage import median_filter
from bake_audio import centroid, load, RATE


def report(data):
    features = np.array([[centroid(hit, i/10) for i in range(20)] for hit in data])
    values = np.median(features, axis=0)
    return values


def metrics(x):
    """Fixed observation windows for different instrument durations."""
    x = np.pad(x[:int(3.6*RATE)], (0, max(0,int(3.6*RATE)-len(x)))).astype(float)
    assert np.isfinite(x).all() and np.max(abs(x)) > 0
    result = []
    for lo,hi in ((100,600),(600,2500),(2500,10000)):
        band = sosfilt(butter(4, [lo,hi], fs=RATE, btype='band', output='sos'), x)
        energy = np.cumsum((band**2)[::-1])[::-1]
        # Observed time for a 20 dB fall of backwards-integrated energy.
        points = np.searchsorted(-energy, -energy[0]*10**np.array([-0.5,-2.5]))
        result.append((points[1]-points[0])/RATE)
    high = np.mean(band[:RATE].reshape(100,-1)**2,axis=1)
    result.append(10*np.argmax(high>=0.5*high.max()))
    f,p = welch(x[int(0.06*RATE):RATE],RATE,nperseg=4096,noverlap=3072)
    peaks = find_peaks(p)[0]
    peaks = peaks[(f[peaks]>=100)&(f[peaks]<2500)]
    strongest = peaks[np.argsort(-p[peaks])[:3]]
    result.extend(f[strongest])
    # Effective occupied bins from spectral entropy; peak excess above a
    # running median is only a proxy for the tonal/noise ratio.
    prob = p/p.sum()
    result.append(np.exp(-np.sum(prob*np.log(prob+1e-20))))
    noise = np.minimum(p,median_filter(p, size=17)).sum()
    result.append(10*np.log10(max(1e-14,p.sum()-noise)/max(1e-14,noise)))
    assert len(result)==9 and np.isfinite(result).all()
    return np.array(result)


def compare(references, pcm, label):
    target = report(references)
    actual = report([pcm])
    error = np.mean(abs(actual-target))
    print(label, 'mean absolute centroid difference over 2 s:', round(error), 'Hz')
    print('  decay (-5 to -25 dB) low/mid/high s | HF onset ms | peaks Hz (rank) | effective bins | tonal/noise dB')
    for name,values in [('takes',np.median([metrics(x) for x in references],axis=0)),('model',metrics(pcm))]:
        print(' ',name, ' '.join(f'{v:.2f}' for v in values))
    return error


def check(archive, folder):
    alloy = folder.split('_')[0].lower()
    references = [load(archive, f'/{folder}/{i}.wav') for i in range(11, 16)]
    pcm = np.frombuffer(subprocess.check_output(['node', 'scripts/render-crash.mjs', alloy]), '<f4')
    error = compare(references,pcm,alloy)
    assert error < {'b20':210,'b10':460,'b8':65}[alloy], 'Crash calibration regression'
    return references[0], pcm


with ZipFile(sys.argv[1]) as archive:
    check(archive, 'B8_new')
    check(archive, 'B10')
    reference, pcm = check(archive, 'B20')

if '--drums' in sys.argv:
    # Independent medium hits. Unknown dimensions and actual stick velocities:
    # report discrepancies, do not treat these as matched physical specimens.
    with ZipFile(sys.argv[sys.argv.index('--drums')+1]) as archive:
        for name,kind,zone in [('Ride','ride','bow'),('Ride Bell','ride','bell'),
                               ('China','china','edge'),('Open Hat','hihat','edge')]:
            take = load(archive, f' - {name} (medium).wav')
            model = np.frombuffer(subprocess.check_output(
                ['node','scripts/render-crash.mjs','--instrument',kind,zone]),'<f4')
            compare([np.pad(take,(0,max(0,2*RATE-len(take))))],model,name)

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
