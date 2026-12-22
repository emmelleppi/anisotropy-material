import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Scalar CPU reference for `docs/techniques/film-and-inside-view.md`. Synthetic motion, nothing used at runtime. */

const G = 9.81;
const OMEGA = 18;
/** 8 mm at 1 g, soft limit at 18 mm. */
const LIMIT = 0.018;
const STATIC = 0.008;
const sag = (a) => (LIMIT * a) / Math.sqrt(((G * LIMIT) / STATIC) ** 2 + a * a);

/** Exact critically damped step towards a constant target. */
function damp(state, target, dt) {
  const delta = state.x - target;
  const change = (state.v + OMEGA * delta) * dt;
  const decay = Math.exp(-OMEGA * dt);
  return { x: target + (delta + change) * decay, v: (state.v - OMEGA * change) * decay };
}

/** Offsets at clip keys, once. The first and last key never differentiate across the loop cut. */
function bakeFilm(times, positions) {
  const offsets = [];
  let state = null;
  for (let k = 0; k < times.length; k++) {
    let acceleration = 0;
    if (k && k < times.length - 1) {
      const dt = times[k] - times[k - 1];
      const next = times[k + 1] - times[k];
      const before = (positions[k] - positions[k - 1]) / dt;
      const after = (positions[k + 1] - positions[k]) / next;
      acceleration = (2 * (after - before)) / (dt + next);
    }
    const target = sag(-G - acceleration);
    state = k ? damp(state, target, times[k] - times[k - 1]) : { x: target, v: 0 };
    offsets.push(state.x);
  }
  return offsets;
}

/** Newton iteration for the polar rotation, here on 2×2 matrices `[a, b, c, d]`. */
function polar(m, steps = 6) {
  let r = m;
  for (let i = 0; i < steps; i++) {
    const [a, b, c, d] = r;
    const det = a * d - b * c;
    r = [(a + d / det) / 2, (b - c / det) / 2, (c - b / det) / 2, (d + a / det) / 2];
  }
  return r;
}

const NONE = 16;
/** First front and back depth of two volumes, from a pass with `min` blending. The eye starts inside one. */
function exitDepth({ frontA = NONE, backA = NONE, frontB = NONE, backB = NONE }, wall) {
  const a = backA < NONE && backA < frontA ? backA : 0;
  const b = backB < NONE && backB < frontB ? backB : 0;
  let exit = Math.max(a, b);
  if (frontA <= b) exit = Math.max(exit, backA);
  if (frontB <= a) exit = Math.max(exit, backB);
  return Math.min(exit === 0 ? wall : exit, wall);
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

describe('film inertia and inside view recipe', () => {
  it('advances exactly: the number of substeps does not matter', () => {
    const once = damp({ x: 0.01, v: -0.2 }, -0.008, 0.1);
    let many = { x: 0.01, v: -0.2 };
    for (let i = 0; i < 50; i++) many = damp(many, -0.008, 0.002);
    assert.ok(Math.abs(once.x - many.x) < 1e-12 && Math.abs(once.v - many.v) < 1e-12);
  });

  it('rests at the static sag, saturates and ignores the loop cut', () => {
    const times = Array.from({ length: 61 }, (_, k) => k / 30);
    const still = bakeFilm(
      times,
      times.map(() => 1)
    );
    const rest = sag(-G);
    assert.ok(still.every((v) => Math.abs(v - rest) < 1e-15));
    assert.ok(Math.abs(rest) < STATIC && Math.abs(sag(-1e6)) <= LIMIT);
    // Constant speed: no inertia, even though the clip jumps by 2 m when it repeats.
    const walk = bakeFilm(times, times);
    assert.ok(walk.every((v) => Math.abs(v - rest) < 1e-12));
    const stop = bakeFilm(
      times,
      times.map((t) => Math.min(t, 1))
    );
    assert.ok(Math.max(...stop.map((v) => Math.abs(v - rest))) > 0.002);
  });

  it('gives the same offset forwards, backwards and after a seek', () => {
    const times = Array.from({ length: 61 }, (_, k) => k / 30);
    const track = bakeFilm(
      times,
      times.map((t) => 0.1 * Math.sin(7 * t))
    );
    const read = (t) => {
      const key = Math.min(times.length - 1.000001, t * 30);
      const k = Math.floor(key);
      return track[k] + (key - k) * (track[k + 1] - track[k]);
    };
    const forward = [0.21, 0.9, 1.4].map(read);
    assert.deepEqual([1.4, 0.9, 0.21].map(read).toReversed(), forward);
  });

  it('removes stretch and squash from the frame of a joint', () => {
    const [c, s] = [Math.cos(0.7), Math.sin(0.7)];
    // Rotation times a symmetric stretch with one axis at 11%.
    const stretched = [c * 0.11, -s * 1.6, s * 0.11, c * 1.6];
    const expected = [c, -s, s, c];
    const error = (steps) =>
      Math.max(...polar(stretched, steps).map((v, i) => Math.abs(v - expected[i])));
    assert.ok(error(6) < 1e-4, `six steps ${error(6)}`);
    assert.ok(error(3) > 0.1, 'three steps are not enough for a strong squash');
  });

  it('merges overlapping volumes without bridging the air', () => {
    assert.equal(exitDepth({ backA: 0.2 }, 3), 0.2);
    assert.equal(exitDepth({ backA: 0.2, frontB: 0.1, backB: 0.5 }, 3), 0.5, 'overlap');
    assert.equal(exitDepth({ backA: 0.2, frontB: 0.4, backB: 0.9 }, 3), 0.2, 'air gap');
    assert.equal(exitDepth({}, 3), 3, 'open volume stops at the room');
    assert.equal(exitDepth({ backA: 5 }, 3), 3);
  });

  it('fades refraction before it leaves the captured image', () => {
    const valid = (uv) => smoothstep(0, 0.04, Math.min(uv, 1 - uv));
    assert.equal(valid(0.5), 1);
    assert.equal(valid(0), 0);
    assert.equal(valid(-0.2), 0);
    assert.ok(valid(0.02) > 0 && valid(0.02) < 1);
  });
});
