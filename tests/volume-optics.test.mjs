import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Scalar CPU reference for `docs/techniques/volume-optics.md`. Synthetic coefficients, nothing used at runtime. */

/** Two-flux (Kubelka–Munk) slab. `k` absorption, `s` backscatter, both per unit length. */
function slab(k, s, depth) {
  const gamma = Math.sqrt(k * (k + 2 * s));
  const r = s / (k + s + gamma);
  const e = Math.exp(-gamma * depth);
  const inv = 1 / (1 - (r * e) ** 2);
  return { reflected: r * (1 - e * e) * inv, transmitted: (1 - r * r) * e * inv };
}

const LUT = { width: 512, unit: 1e-6, octaves: 20 };
const lutCoord = (meters) => Math.min(1, Math.log2(1 + Math.max(0, meters) / LUT.unit) / LUT.octaves);
const lutMeters = (x) => (2 ** (LUT.octaves * x) - 1) * LUT.unit;

/** `eta` = incident IOR / transmitted IOR. Returns the unit direction and the unpolarized Fresnel share. */
function dielectric(i, normal, eta) {
  const dot = i[0] * normal[0] + i[1] * normal[1];
  const n = dot > 0 ? normal.map((v) => -v) : normal;
  if (eta === 1) return { dir: i, fresnel: 0 };
  const ci = Math.min(1, Math.abs(dot));
  const k = 1 - eta * eta * (1 - ci * ci);
  if (k <= 0) return { dir: null, fresnel: 1 };
  const ct = Math.sqrt(k);
  const rs = (eta * ci - ct) / (eta * ci + ct);
  const rp = (ci - eta * ct) / (ci + eta * ct);
  return {
    dir: i.map((v, a) => eta * v + (eta * ci - ct) * n[a]),
    fresnel: 0.5 * (rs * rs + rp * rp),
  };
}

/** Front faces add their distance to the receiver, back faces subtract it: the air between solids cancels. */
const signedPath = (crossings, receiver) =>
  crossings.reduce((sum, { depth, front }) => sum + (front ? 1 : -1) * (receiver - depth), 0);

/** Integer corner deposit. Cost per splat is constant, whatever the penumbra radius. */
function deposit(size, splats) {
  const scale = 65536;
  const diff = new Int32Array(size * size);
  const corner = (x, y, v) => {
    if (x < size && y < size) diff[y * size + x] += v;
  };
  for (const { x, y, radius, energy } of splats) {
    const width = 2 * radius + 1;
    const flux = Math.round((energy * scale) / (width * width));
    const [x0, y0] = [Math.max(0, x - radius), Math.max(0, y - radius)];
    const [x1, y1] = [Math.min(size, x + radius + 1), Math.min(size, y + radius + 1)];
    corner(x0, y0, flux);
    corner(x1, y0, -flux);
    corner(x0, y1, -flux);
    corner(x1, y1, flux);
  }
  for (let y = 0; y < size; y++)
    for (let x = 1; x < size; x++) diff[y * size + x] += diff[y * size + x - 1];
  for (let y = 1; y < size; y++)
    for (let x = 0; x < size; x++) diff[y * size + x] += diff[(y - 1) * size + x];
  return Float64Array.from(diff, (v) => v / scale);
}

const close = (actual, expected, eps, label) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${label ?? 'value'}: ${actual} vs ${expected}`);

describe('volume optics recipe', () => {
  it('keeps the slab energy bounded and reduces to Beer without scattering', () => {
    for (const k of [0.01, 0.4, 12])
      for (const s of [0, 0.3, 5])
        for (const depth of [0, 0.02, 1, 40]) {
          const { reflected, transmitted } = slab(k, s, depth);
          assert.ok(reflected >= 0 && transmitted >= 0 && reflected + transmitted <= 1 + 1e-12);
          if (s === 0) close(transmitted, Math.exp(-k * depth), 1e-12, 'Beer');
        }
    assert.equal(slab(0.4, 0.3, 0).reflected, 0);
    close(slab(0.4, 0.3, 0).transmitted, 1, 1e-12, 'empty slab');
  });

  it('gives the same result for one slab or two stacked halves', () => {
    const half = slab(0.4, 1.3, 0.5);
    const whole = slab(0.4, 1.3, 1);
    const inv = 1 / (1 - half.reflected ** 2);
    close(whole.transmitted, half.transmitted ** 2 * inv, 1e-12, 'T');
    close(whole.reflected, half.reflected * (1 + half.transmitted ** 2 * inv), 1e-12, 'R');
  });

  it('must average fluxes over a band, not coefficients', () => {
    const narrow = [0.1, 10].map((k) => slab(k, 0, 1).transmitted);
    const flux = (narrow[0] + narrow[1]) / 2;
    assert.ok(
      flux > 70 * slab(5.05, 0, 1).transmitted,
      'a mean coefficient hides the transparent wavelength'
    );
  });

  it('covers micrometres to a metre with a 512 texel logarithmic table', () => {
    let worst = 0;
    for (let i = 0; i <= 4000; i++) {
      const meters = 1e-6 * 10 ** ((i / 4000) * 6);
      const x = lutCoord(meters) * (LUT.width - 1);
      const lo = Math.min(LUT.width - 2, Math.floor(x));
      const at = (j) => slab(800, 2600, lutMeters(j / (LUT.width - 1))).transmitted;
      const read = at(lo) + (x - lo) * (at(lo + 1) - at(lo));
      worst = Math.max(worst, Math.abs(read - slab(800, 2600, meters).transmitted));
    }
    assert.ok(worst < 2e-4, `worst ${worst}`);
  });

  it('refracts by Snell, passes straight at equal IOR and reports total internal reflection', () => {
    const angle = 0.6;
    const into = dielectric([Math.sin(angle), -Math.cos(angle)], [0, 1], 1 / 1.36);
    close(into.dir[0], Math.sin(angle) / 1.36, 1e-12, 'Snell');
    close(Math.hypot(...into.dir), 1, 1e-12, 'unit length');
    close(dielectric([0, -1], [0, 1], 1 / 1.5).fresnel, 0.04, 1e-12, 'normal incidence');
    assert.deepEqual(dielectric([0.6, -0.8], [0, 1], 1), { dir: [0.6, -0.8], fresnel: 0 });
    const critical = Math.asin(1 / 1.36);
    const leaving = (a) => dielectric([Math.sin(a), Math.cos(a)], [0, 1], 1.36);
    assert.equal(leaving(critical + 0.01).fresnel, 1);
    assert.ok(leaving(critical - 0.01).fresnel < 1);
    // The two faces of a plate cancel: no focusing from flat parallel surfaces.
    close(dielectric(into.dir, [0, 1], 1.36).dir[0], Math.sin(angle), 1e-12, 'parallel plate');
  });

  it('excludes the air between two solids', () => {
    const crossings = [
      { depth: 1, front: true },
      { depth: 2, front: false },
      { depth: 4, front: true },
      { depth: 7, front: false },
    ];
    close(signedPath(crossings, 10), 4, 1e-12, 'path');
    assert.equal(signedPath(crossings.toReversed(), 10), signedPath(crossings, 10));
  });

  it('conserves deposited energy and does not depend on the order', () => {
    const splats = [
      { x: 20, y: 20, radius: 0, energy: 1 },
      { x: 30, y: 33, radius: 7, energy: 0.5 },
      { x: 31, y: 30, radius: 3, energy: -0.25 },
    ];
    const map = deposit(64, splats);
    close(
      map.reduce((a, b) => a + b),
      1.25,
      3e-3,
      'energy'
    );
    assert.deepEqual(deposit(64, splats.toReversed()), map);
    close(map[33 * 64 + 37], 0.5 / 225, 2e-5, 'footprint edge');
    assert.equal(map[33 * 64 + 38], 0);
  });
});
