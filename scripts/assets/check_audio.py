"""Compare dry 18" B8, B10 and B20 crashes to other takes of each instrument."""
import subprocess
import sys
from functools import lru_cache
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


@lru_cache(maxsize=None)
def render(*args):
    pcm = np.frombuffer(subprocess.check_output(['node', 'scripts/render-crash.mjs', *args]), '<f4')
    assert np.isfinite(pcm).all() and .01 < np.max(abs(pcm)) < 1
    return pcm


def export_clips(prefix, reference, hybrid, neural):
    # Independent take, identical band limit, duration and RMS within a trial.
    frames = min(4*RATE, len(reference), len(hybrid), len(neural))
    clips = np.stack([x[:frames] for x in (reference, hybrid, neural)])
    clips[:, -RATE//4:] *= np.linspace(1, 0, RATE//4)
    clips /= np.sqrt(np.mean(clips**2, axis=1, keepdims=True))
    clips *= 0.82/np.max(abs(clips))
    for name, audio in zip(('recording', 'hybrid', 'neural'), clips):
        write(Path(f'public/audio/{prefix}{name}.wav'), RATE, np.rint(audio*32767).astype('<i2'))


def check(archive, folder):
    alloy = folder.split('_')[0].lower()
    references = [load(archive, f'/{folder}/{i}.wav') for i in range(11, 16)]
    pcm = render(alloy)
    error = compare(references,pcm,alloy)
    assert error < {'b20':210,'b10':460,'b8':65}[alloy], 'Crash calibration regression'
    neural = render(alloy, '--neural')
    error = compare(references, neural, alloy+' neural')
    assert error < {'b20':210,'b10':460,'b8':65}[alloy], 'Neural crash regression'
    if '--export' in sys.argv:
        export_clips('' if alloy=='b20' else alloy+'-', references[0], pcm, neural)


with ZipFile(sys.argv[1]) as archive:
    check(archive, 'B8_new')
    check(archive, 'B10')
    check(archive, 'B20')


def kit(path, unseen):
    # Unknown dimensions, mic mix and velocities. Use unmodified presets and
    # report transfer errors separately from the same-instrument tests.
    cases = [('Ride','ride','bow'), ('Ride Bell','ride','bell'), ('Open Hat','hihat','edge')]
    cases.append(('Crash','crash','edge') if unseen else ('China','china','edge'))
    forces = [('medium', '0.575')]
    if unseen:
        forces += [('soft','0.25'), ('hard','0.9')]
    errors = []
    with ZipFile(path) as archive:
        for name, kind, zone in cases:
            for force, velocity in forces:
                take = load(archive, f' - {name} ({force}).wav')
                ref = [np.pad(take, (0,max(0,2*RATE-len(take))))]
                args = ('--instrument',kind,zone,velocity)
                base, learned = render(*args), render(*args,'--neural')
                row = [np.mean(abs(report([x])-report(ref))) for x in (base,learned)]
                errors.append(row)
                print(name, force, 'hybrid / neural Hz', np.round(row).astype(int))
                if not unseen:
                    compare(ref, base, name)
                    compare(ref, learned, name+' neural')
                    if '--export' in sys.argv:
                        prefix = 'bell' if zone=='bell' else kind
                        export_clips(prefix+'-', take, base, learned)
    print(Path(path).name, 'unseen kit' if unseen else 'held-out dynamics',
          'mean Hz hybrid / neural', np.mean(errors,axis=0).round(1))


if '--drums' in sys.argv:
    kit(sys.argv[sys.argv.index('--drums')+1], False)
for i, arg in enumerate(sys.argv):
    if arg == '--unseen':
        kit(sys.argv[i+1], True)

if '--export' in sys.argv:
    comparison = np.frombuffer(subprocess.check_output(
        ['node', 'scripts/render-crash.mjs', '--compare']), '<f4')
    assert len(comparison) == 16*RATE and np.max(abs(comparison)) <= 1
    write(Path('public/audio/surface.wav'), RATE, np.rint(comparison*32767).astype('<i2'))
