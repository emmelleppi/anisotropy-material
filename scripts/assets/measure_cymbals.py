"""Re-measure product photos locally. No image bytes in the exported dataset."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess

import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d, map_coordinates, maximum_filter
from scipy.optimize import least_squares


ROOT = Path('scripts/assets')
DATA = ROOT/'zildjianBuilds.json'


def gray(file):
    data = subprocess.check_output(['ffmpeg', '-v', 'error', '-nostdin', '-threads', '1',
                                    '-i', file, '-frames:v', '1', '-pix_fmt', 'gray',
                                    '-f', 'image2pipe', '-vcodec', 'pgm', '-'])
    magic, dimensions, maximum, pixels = data.split(b'\n', 3)
    w, h = dimensions.split()
    assert magic == b'P5' and maximum == b'255'
    return np.frombuffer(pixels, 'u1').reshape(int(h), int(w))


def silhouette(im, diameter):
    """Fit the same parabolic bow and blended dome used by profile.ts."""
    mask = im < 214
    cols = np.flatnonzero(mask.sum(axis=0) >= 2)
    if len(cols) < 201:
        return None
    r = (cols[-1]-cols[0])/2
    x = (cols-cols.mean())/r
    y = -np.argmax(mask[:, cols], axis=0)/r

    def residual(params):
        baseline, tilt, bow, radius, height = params
        dome = np.maximum(0, 1-(x/radius)**2)
        return baseline + tilt*x + bow*(1-x*x) + height*dome*(.65+.35*dome) - y

    fit = least_squares(residual, [y.min(), 0, .1, .25, .06], loss='soft_l1', f_scale=1/r,
                        bounds=([-5, -.1, .01, .1, .005], [1, .1, .3, .6, .22]))
    _, _, bow, radius, height = fit.x
    error = np.sqrt(np.mean(fit.fun**2))*r
    if not fit.success or r < 100 or error > 2.5:
        return None
    return dict(bowMm=round(bow*diameter/2, 1), bellMm=round(radius*diameter, 1),
                riseMm=round(height*diameter/2, 1), rmsPx=round(error, 2))


def texture(im, diameter):
    """Visible texture proxies. A reflection is not a depth measurement."""
    # Estimate the projected rim from foreground occupancy. Avoid the centre,
    # ink, clipped highlights and perforations when sampling the outer bow.
    y, x = np.where(im[::5, ::5] < 232)
    if not len(x):
        return None
    cx, cy = np.percentile(x, [0.2, 99.8])*5, np.percentile(y, [0.2, 99.8])*5
    rx, ry = np.ptp(cx)/1.96, np.ptp(cy)/1.96
    if rx < 900 or ry/rx < .65:
        return None
    # Equal angular sectors, radial samples ~one source pixel apart.
    theta = np.arange(2048)[:, None]*(2*np.pi/2048)
    radius = np.arange(int(.53*rx), int(.91*rx))
    a = map_coordinates(im, [cy.mean()+ry/rx*np.sin(theta)*radius,
                              cx.mean()+np.cos(theta)*radius], order=1, output=float)
    valid = (a > 75) & (a < 246)
    # A pitch must recur across sectors. Count only well-resolved cycles;
    # fine grooves below three pixels and low-contrast sectors are censored.
    line = a-gaussian_filter1d(a, 5, axis=1)
    power = abs(np.fft.rfft(line*np.hanning(len(radius)), axis=1))**2
    pitch = diameter/(2*rx*np.fft.rfftfreq(len(radius))[1:])
    ok = (pitch < 2.5) & (pitch >= 3*diameter/(2*rx))
    curves = power[:, 1:][:, ok]
    keep = (valid.mean(axis=1) > .97) & (np.std(line, axis=1) > .65)
    grooves = {}
    if keep.sum() >= 160:
        peak = np.argmax(curves[keep], axis=1)
        periods = pitch[ok][peak]
        center = np.median(periods)
        agree = np.mean(abs(periods/center-1) < .12)
        if agree > .35:
            grooves = dict(periodMm=round(center, 2), agreement=round(agree, 2))

    # Detect contrast extrema after removing concentric texture and broad
    # reflections. Scales correspond to apparent diameters, not punch sizes.
    dr = diameter/(2*rx)
    dt = np.pi*.72*diameter/2048
    scales = [6, 10, 15, 21]
    blurred = [gaussian_filter(a, (mm/dt, mm/dr), mode=('wrap', 'nearest'))
               for mm in [1, 2, 3.5, 5.5, 8, 12]]
    response = np.stack([abs(b-c)/np.log(v/u) for b, c, u, v in
                         zip(blurred, blurred[1:], [1, 2, 3.5, 5.5, 8], [2, 3.5, 5.5, 8, 12])])
    peaks = response[:4].max(axis=0)
    window = (2*int(5/dt)+1, 2*int(5/dr)+1)
    clean = ~maximum_filter(~valid, size=window, mode='wrap')
    clean[:, :window[1]] = clean[:, -window[1]:] = False
    mask = clean & (peaks == maximum_filter(peaks, size=window, mode='wrap'))
    mask &= (peaks > 4) & (peaks > response[-1])
    area = clean.sum()*dr*dt
    if area < 5000 or mask.sum() < 12:
        return grooves or None
    sizes = np.array(scales)[np.argmax(response[:, mask], axis=0)]
    inner = np.arange(mask.shape[1]) < mask.shape[1]/2
    density = [round(1e4*(mask & zone).sum()/max(1, (clean & zone).sum()*dr*dt), 1)
               for zone in (inner, ~inner)]
    return dict(**grooves, visiblePer100cm2=density, scaleMm=round(sizes.mean(), 1))


def measure(folder, item, entry):
    entry = {k: entry[k] for k in ('family', 'photo', 'listings', 'side') if k in entry}
    diameter = item['diameter']*25.4
    if entry['photo']:
        entry['texture'] = texture(gray(folder/'hi'/f"{entry['photo']}.jpg"), diameter)
    if entry.get('side'):
        entry['silhouette'] = silhouette(gray(folder/'profiles'/entry['side']), diameter)
    masses = [int(re.search(r'-(\d+)g(?:-|$)', s)[1]) for s in entry['listings']]
    if masses:
        entry['grams'] = round(float(np.median(masses)))
    return entry


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--manifest', type=Path, default=DATA)
    args = parser.parse_args()
    catalog = json.loads((ROOT/'zildjianLevels.json').read_text())
    inputs = json.loads(args.manifest.read_text())
    with ThreadPoolExecutor(3) as pool:
        rows = list(pool.map(lambda item: measure(args.folder, item, inputs[item['id']]), catalog))
    DATA.write_text(json.dumps({x['id']: row for x, row in zip(catalog, rows)})+'\n')
    subprocess.run(['pnpm', 'exec', 'biome', 'format', '--write', DATA], check=True)
