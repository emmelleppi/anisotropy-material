"""
Bakes the detail maps of the cymbal material. Deterministic: same file in, same bytes out.

    /Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/assets/bake_surface_maps.py

Blender is only the runtime here (its Python ships numpy and writes PNG); nothing is modelled.

public/textures/lathe.png   8192 x 4. One texel row of lathing, 1024 grooves long.
    R  slope across the grooves, 0.5 = flat. Scalloped like the cut of a round-nosed tool,
       with the pitch and depth of every groove a little different.
    G  tone: 1 = clean metal, lower in the valley of a groove, more so in the deep ones.
    B  band: how deep the tool bit, averaged over a few grooves, 0.5 = average. Drives roughness.

public/textures/metal-detail.png   512 x 512, covers the entire blank.
    R,G  slope of the centimetre-scale undulation hammering leaves in the plate, 0.5 = flat.
    B    grunge: uneven oxidation and handling marks, 0 = clean.

public/textures/wear.png   1536 x 1536, one disc. R scratches, G pitting, B wiping and stains.
"""

import os

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "public", "textures")

LATHE_WIDTH = 8192
LATHE_GROOVES = 1024
DETAIL_SIZE = 512


def periodic_noise_1d(rng, n, lo, hi, falloff):
    """Band-limited noise that wraps, zero mean, unit variance."""
    spectrum = np.zeros(n // 2 + 1, dtype=complex)
    k = np.arange(lo, hi + 1)
    spectrum[lo : hi + 1] = (rng.normal(size=k.size) + 1j * rng.normal(size=k.size)) / k**falloff
    signal = np.fft.irfft(spectrum, n)
    return signal / signal.std()


def periodic_noise_2d(rng, n, lo, hi, falloff):
    fx = np.fft.fftfreq(n, 1 / n)
    kx, ky = np.meshgrid(fx, fx)
    k = np.hypot(kx, ky)
    mask = (k >= lo) & (k <= hi)
    amplitude = np.where(mask, 1 / np.maximum(k, 1) ** falloff, 0)
    spectrum = (rng.normal(size=(n, n)) + 1j * rng.normal(size=(n, n))) * amplitude
    return spectrum, kx, ky


def bake_lathe():
    rng = np.random.default_rng(1877)
    n = LATHE_GROOVES

    # How deep the tool bites drifts slowly, then every groove adds its own error
    drift = periodic_noise_1d(rng, n, 4, 40, 0.8)
    depth = np.clip(1 + 0.35 * drift + 0.22 * rng.normal(size=n), 0.25, None)
    deep = rng.random(n) < 0.12
    depth[deep] *= 1.5

    widths = np.exp(0.22 * rng.normal(size=n))
    widths[deep] *= 1.2
    edges = np.concatenate([[0], np.cumsum(widths)]) / widths.sum() * LATHE_WIDTH

    x = np.arange(LATHE_WIDTH) + 0.5
    groove = np.clip(np.searchsorted(edges, x, side="right") - 1, 0, n - 1)
    width = edges[groove + 1] - edges[groove]
    t = (x - edges[groove]) / width

    # Scallop h = depth * (2t - 1)^2: a cusp at each ridge, the valley in the middle
    slope = depth[groove] * (2 * t - 1) / width
    slope /= np.percentile(np.abs(slope), 97)
    valley = np.exp(-(((t - 0.5) / 0.2) ** 2))
    dirt = np.clip((depth[groove] - 0.9) / 1.6, 0, 1)
    # The line left by a heavier pass often survives the next pass as a dark hairline.
    # Vary its width and depth independently of the broad feed bands.
    lip = np.exp(-(((t - 0.16) / 0.085) ** 2))
    bite = rng.random(n)[groove] ** 2
    tone = np.clip(1 - valley * (0.12 + 0.52 * dirt + 0.36 * bite)
                   - lip * (0.1 + 0.48 * bite) - 0.1 * bite, 0, 1)
    # The band follows the drift of the tool, not single grooves, or every deep cut reads as a ring
    smooth = np.convolve(np.tile(depth, 3), np.hanning(9) / np.hanning(9).sum(), mode="same")[n : 2 * n]
    band = np.clip(0.5 + 0.5 * (smooth[groove] - 1), 0, 1)

    row = np.stack([np.clip(slope * 0.5 + 0.5, 0, 1), tone, band, np.ones_like(tone)], axis=-1)
    save("lathe.png", np.repeat(row[None], 4, axis=0))


def bake_detail():
    rng = np.random.default_rng(404)
    n = DETAIL_SIZE

    # Undulation: slopes straight from the spectrum, so the map tiles and has no bias
    spectrum, kx, ky = periodic_noise_2d(rng, n, 3, 25, 1.6)
    sx = np.fft.ifft2(spectrum * 1j * kx).real
    sy = np.fft.ifft2(spectrum * 1j * ky).real
    scale = 3 * np.sqrt((sx**2 + sy**2).mean() / 2)
    sx = np.clip(sx / scale, -1, 1)
    sy = np.clip(sy / scale, -1, 1)

    # Grunge: soft blotches with a few denser patches
    spectrum, _, _ = periodic_noise_2d(rng, n, 1, 96, 1.35)
    cloud = np.fft.ifft2(spectrum).real
    cloud = (cloud - cloud.mean()) / cloud.std()
    grunge = np.clip(0.5 + 0.28 * cloud, 0, 1) ** 1.6

    save("metal-detail.png", np.stack([sx * 0.5 + 0.5, sy * 0.5 + 0.5, grunge, np.ones_like(grunge)], axis=-1))


def bake_wear():
    rng = np.random.default_rng(5401)
    size = 1536
    data = np.zeros((size, size, 4), dtype=np.float32)
    data[:, :, 3] = 1

    def centre():
        angle = rng.uniform(0, 2*np.pi)
        return size * (0.5 + 0.495 * np.sqrt(rng.random()) * np.array([np.cos(angle), np.sin(angle)]))

    def stroke(points, strength, channel):
        x, y = points.T
        u, v = np.floor(points).astype(int).T
        for i in (0, 1):
            for j in (0, 1):
                a, b = u+i, v+j
                keep = (a >= 0) & (b >= 0) & (a < size) & (b < size)
                w = strength * (1 - abs(x-a)) * (1 - abs(y-b))
                np.maximum.at(data[:, :, channel], (b[keep], a[keep]), w[keep])

    # Isolated hairlines, short scuffs in loose parallel groups, occasional long drags.
    for _ in range(430):
        origin = centre()
        angle = rng.uniform(0, 2*np.pi)
        direction = np.array([np.cos(angle), np.sin(angle)])
        normal = np.array([-direction[1], direction[0]])
        length = 6 + rng.exponential(26)
        for _ in range(1 + int(rng.exponential(2.6))):
            t = np.linspace(-1, 1, int(4 * length))
            along = length * (rng.uniform(0.2, 0.65) * t + rng.normal(0, 0.14))
            cross = rng.normal(0, 4) + length * (rng.normal(0, 0.04) * t**2 + rng.normal(0, 0.025) * t)
            path = origin + np.outer(along, direction) + np.outer(cross, normal)
            stroke(path, (1-t**2) * rng.uniform(0.12, 0.96) * rng.uniform(0.4, 1, len(t)), 0)

    # Dark inclusions in the alloy, some in clusters. A small subset have a diffuse halo.
    for _ in range(850):
        origin = centre()
        count = 1 + int(rng.exponential(6))
        points = origin + rng.normal(0, rng.uniform(1, 14), (count, 2))
        stroke(points, rng.uniform(0.28, 1, count), 1)
        if rng.random() < 0.19:
            spread = rng.uniform(1.2, 5)
            stroke(origin + rng.normal(0, spread, (180, 2)), rng.uniform(0.04, 0.36, 180), 2)

    # A cloth describes broken arcs around unrelated centres, crossing the tool marks.
    for _ in range(26):
        origin = centre()
        direction = rng.uniform(0, 2*np.pi)
        radius = rng.uniform(110, 510)
        pivot = origin - radius * np.array([np.cos(direction), np.sin(direction)])
        span = rng.uniform(50, 180) / radius
        for _ in range(rng.integers(8, 80)):
            t = np.linspace(-1, 1, 700)
            angle = direction + span * (t + rng.normal(0, 0.16))
            path = pivot + (radius + rng.normal(0, 9)) * np.stack([np.cos(angle), np.sin(angle)], axis=1)
            stroke(path, (1-t*t) * rng.uniform(0.03, 0.44), 2)
    save("wear.png", data)


def save(name, rgba):
    height, width, _ = rgba.shape
    image = bpy.data.images.new(name, width=width, height=height, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(rgba.astype(np.float32).ravel())
    image.filepath_raw = os.path.join(OUT, name)
    image.file_format = "PNG"
    image.save()
    print(f"[bake_surface_maps] {name} {width}x{height}")


os.makedirs(OUT, exist_ok=True)
bake_lathe()
bake_detail()
bake_wear()
