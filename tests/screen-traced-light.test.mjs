import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Scalar CPU reference for `docs/techniques/screen-traced-light.md`. One vertical slice, nothing used at runtime. */

/** Averages radiance and depth of the nearest layer only. */
function reduce(texels, layer = 0.06) {
  let nearest = Infinity;
  let sum = 0;
  let count = 0;
  for (const { z, light } of texels) {
    if (z < nearest - layer) {
      sum = 0;
      count = 0;
    }
    nearest = Math.min(nearest, z);
    if (z < nearest + layer) {
      sum += light;
      count++;
    }
  }
  return { z: nearest, light: sum / count };
}

/** Bilinear weights cut by the relative depth difference. A small constant avoids dividing by zero. */
function resolve(samples, z, tolerance = 0.045) {
  let sum = 0;
  let weight = 0.025;
  for (const s of samples) {
    const t = Math.min(1, Math.max(0, (Math.abs(s.z - z) / z - 0.008) / (tolerance - 0.008)));
    const k = s.w * (1 - t * t * (3 - 2 * t));
    sum += k * s.light;
    weight += k;
  }
  return sum / weight;
}

/** Slice of a room: eye at the origin looking to -Z, floor at -1, far wall at 6, optional thin bar. */
function depthAt(slope, { wall = 6, bar = null } = {}) {
  let z = slope < 0 ? Math.min(wall, -1 / slope) : wall;
  if (bar && slope > bar.low && slope < bar.high) z = Math.min(z, bar.z);
  return z;
}

/** Quadratic steps. A hit needs the ray to pass from in front to just behind a visible surface. */
function trace(
  origin,
  dir,
  scene,
  { steps = 64, thickness = 0.045, view = 1, needCrossing = true } = {}
) {
  let before = true;
  for (let i = 1; i <= steps; i++) {
    const t = 0.025 + 8 * (i / steps) ** 2;
    const y = origin.y + t * dir.y;
    const z = origin.z + t * dir.z;
    if (z < 0.06 || Math.abs(y / z) > view) return { t: null, reason: 'left the screen' };
    const dz = z - depthAt(y / z, scene);
    if ((before || !needCrossing) && dz >= 0 && dz < thickness + 0.055 * t) return { t, y, z };
    before = dz < 0;
  }
  return { t: null, reason: 'missed' };
}

describe('screen traced light recipe', () => {
  it('never mixes the two sides of a silhouette', () => {
    const texels = [
      { z: 5, light: 9 },
      { z: 1, light: 0.2 },
      { z: 5.01, light: 9 },
      { z: 1.01, light: 0.4 },
    ];
    const near = reduce(texels);
    assert.equal(near.z, 1);
    assert.ok(Math.abs(near.light - 0.3) < 1e-12);
    assert.deepEqual(reduce(texels.toReversed()).z, near.z);
  });

  it('does not leak light over a depth edge when upsampling', () => {
    const samples = [
      { w: 0.25, z: 1, light: 0 },
      { w: 0.75, z: 5, light: 4 },
    ];
    assert.equal(resolve(samples, 1), 0);
    assert.ok(resolve(samples, 5) > 3.8);
  });

  it('finds the wall seen in a floor reflection', () => {
    const origin = { y: -1, z: 4 };
    const dir = { y: 0.4 / Math.hypot(0.4, 1), z: 1 / Math.hypot(0.4, 1) };
    const hit = trace(origin, dir, {});
    const exact = (6 - 4) / dir.z;
    assert.ok(hit.t !== null && Math.abs(hit.t - exact) < 0.3, `t ${hit.t} vs ${exact}`);
  });

  it('passes behind a foreground bar instead of reflecting it', () => {
    const bar = { low: -0.18, high: -0.14, z: 2 };
    const origin = { y: -1, z: 4 };
    const dir = { y: 0.4 / Math.hypot(0.4, 1), z: 1 / Math.hypot(0.4, 1) };
    const hit = trace(origin, dir, { bar });
    assert.ok(hit.t === null || hit.z > 5.5, 'the bar is far in front of the ray');
  });

  it('gives up when the ray leaves the image: that light must come from elsewhere', () => {
    const up = trace({ y: -1, z: 1.2 }, { y: 0.98, z: 0.2 }, {});
    assert.equal(up.t, null);
    assert.equal(up.reason, 'left the screen');
    const back = trace({ y: -1, z: 3 }, { y: 0.1, z: -0.99 }, {});
    assert.equal(back.t, null, 'nothing behind the camera is known');
  });
});
