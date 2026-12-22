import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Scalar CPU reference for `docs/techniques/surface-nets-tiles.md`. Small grids, nothing used at runtime. */

const N = 32;
const at = (x, y, z) => x + N * (y + N * z);
const STRIDE = [1, N, N * N];
const TILE = 4;
const T = N / TILE;

const uniform = Float64Array.from({ length: N }, (_, i) => (i - (N - 1) / 2) * 0.1);
/** Same extent, twice the density in the middle band. One rectilinear lattice: no hanging vertices. */
const banded = (() => {
  const steps = Array.from({ length: N - 1 }, (_, i) => (i >= 8 && i < 24 ? 0.05 : 0.1));
  const axis = [0];
  for (const step of steps) axis.push(axis.at(-1) + step);
  return Float64Array.from(axis, (v) => v - axis.at(-1) / 2);
})();

function sampleField(field, axis = uniform) {
  const values = new Float32Array(N ** 3);
  for (let z = 0; z < N; z++)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) values[at(x, y, z)] = field(axis[x], axis[y], axis[z]);
  return values;
}

/** Each sign-changing edge owns one quad between its four adjacent cells. Ordered by anchor, then axis. */
function quadsOf(values, visit = null) {
  const quads = [];
  for (let z = 1; z < N - 1; z++)
    for (let y = 1; y < N - 1; y++)
      for (let x = 1; x < N - 1; x++) {
        if (
          visit &&
          !visit[Math.floor(x / TILE) + T * (Math.floor(y / TILE) + T * Math.floor(z / TILE))]
        )
          continue;
        const i = at(x, y, z);
        for (let axis = 0; axis < 3; axis++) {
          const inside = values[i] < 0;
          if (inside === values[i + STRIDE[axis]] < 0) continue;
          const u = STRIDE[(axis + 1) % 3];
          const v = STRIDE[(axis + 2) % 3];
          const ring = [i, i - u, i - u - v, i - v];
          quads.push(inside ? ring : ring.toReversed());
        }
      }
  return quads;
}

/** Vertex of a cell: mean of its edge crossings, in lattice units mapped to the real axis. */
function vertexOf(values, cell, axis) {
  const base = [cell % N, Math.floor(cell / N) % N, Math.floor(cell / (N * N))];
  const sum = [0, 0, 0];
  let count = 0;
  for (let a = 0; a < 3; a++)
    for (let k = 0; k < 4; k++) {
      const start = [0, 0, 0];
      start[(a + 1) % 3] = k & 1;
      start[(a + 2) % 3] = k >> 1;
      const i = cell + start[0] + start[1] * N + start[2] * N * N;
      const [d0, d1] = [values[i], values[i + STRIDE[a]]];
      if (d0 < 0 === d1 < 0) continue;
      start[a] = Math.abs(d0) / (Math.abs(d0) + Math.abs(d1));
      for (let c = 0; c < 3; c++) sum[c] += start[c];
      count++;
    }
  return sum.map((v, c) => {
    const span = axis[base[c] + 1] - axis[base[c]];
    return axis[base[c]] + (v / count) * span;
  });
}

function edgeUse(quads) {
  const uses = new Map();
  for (const quad of quads)
    for (let k = 0; k < 4; k++) {
      const [a, b] = [quad[k], quad[(k + 1) % 4]];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  return uses;
}

/** A face with diagonal signs makes four quads share one edge. Fill the shallower outside corner. */
function repair(values) {
  const out = values.slice();
  const queue = [];
  const face = (i, u, v) => {
    const corners = [i, i + u, i + v, i + u + v];
    const [a, b, c, d] = corners.map((k) => out[k] < 0);
    if (a !== d || b !== c || a === b) return;
    const [p, q] = a ? [corners[1], corners[2]] : [corners[0], corners[3]];
    queue.push(out[q] < out[p] ? q : p);
  };
  const around = (i) => {
    for (let a = 0; a < 3; a++) {
      const [u, v] = [STRIDE[a], STRIDE[(a + 1) % 3]];
      for (const o of [0, u, v, u + v]) if (i - o >= 0 && i - o + u + v < out.length) face(i - o, u, v);
    }
  };
  for (let z = 0; z < N - 1; z++)
    for (let y = 0; y < N - 1; y++)
      for (let x = 0; x < N - 1; x++)
        for (let a = 0; a < 3; a++) face(at(x, y, z), STRIDE[a], STRIDE[(a + 1) % 3]);
  let edits = 0;
  while (queue.length) {
    const i = queue.shift();
    if (out[i] < 0) continue;
    out[i] = -0.02;
    edits++;
    around(i);
  }
  return { values: out, edits };
}

const sphere =
  (r, cx = 0) =>
  (x, y, z) =>
    Math.hypot(x - cx, y, z) - r;
const moving = (t) => {
  const [a, b] = [sphere(0.5, -0.8 + t), sphere(0.35, 0.7)];
  return (x, y, z) => Math.min(a(x, y, z), b(x, y, z));
};

/** Tiles touched at any baked tick, widened by `band` around the surface. */
function bakeTiles(times, band) {
  const mask = new Uint8Array(T ** 3);
  for (const t of times) {
    const values = sampleField(moving(t));
    for (let i = 0; i < values.length; i++)
      if (Math.abs(values[i]) < band) {
        const [x, y, z] = [i % N, Math.floor(i / N) % N, Math.floor(i / (N * N))];
        mask[Math.floor(x / TILE) + T * (Math.floor(y / TILE) + T * Math.floor(z / TILE))] = 1;
      }
  }
  return mask;
}

describe('surface nets recipe', () => {
  it('extracts a closed, outward facing sphere on uniform and banded lattices', () => {
    for (const axis of [uniform, banded]) {
      const values = sampleField(sphere(0.7), axis);
      const quads = quadsOf(values);
      const uses = edgeUse(quads);
      assert.ok([...uses.values()].every((n) => n === 2));
      const cells = new Set(quads.flat());
      assert.equal(cells.size - uses.size + quads.length, 2, 'Euler characteristic');
      const position = new Map([...cells].map((c) => [c, vertexOf(values, c, axis)]));
      let error = 0;
      for (const p of position.values()) error = Math.max(error, Math.abs(Math.hypot(...p) - 0.7));
      assert.ok(error < 0.012, `radius error ${error}`);
      for (const quad of quads) {
        const [a, b, c] = quad.map((id) => position.get(id));
        const u = b.map((v, i) => v - a[i]);
        const w = c.map((v, i) => v - a[i]);
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        assert.ok(n[0] * a[0] + n[1] * a[1] + n[2] * a[2] > 0, 'winding');
      }
    }
  });

  it('divides central differences by the local span at a density change', () => {
    const i = 8;
    const field = (x) => 3 * x;
    const delta = field(banded[i + 1]) - field(banded[i - 1]);
    assert.ok(Math.abs(delta / (banded[i + 1] - banded[i - 1]) - 3) < 1e-9);
    assert.ok(Math.abs(delta / 0.2 - 3) > 0.7, 'a constant spacing bends the normal');
  });

  it('splits edges shared by four quads', () => {
    const values = sampleField(() => 1);
    for (const [x, y] of [
      [12, 12],
      [13, 13],
    ])
      for (let z = 10; z < 15; z++) values[at(x, y, z)] = -0.5;
    values[at(13, 12, 12)] = 0.3;
    assert.ok([...edgeUse(quadsOf(values)).values()].some((n) => n === 4));
    const fixed = repair(values);
    assert.ok(fixed.edits > 0 && fixed.edits < 12, `edits ${fixed.edits}`);
    assert.ok([...edgeUse(quadsOf(fixed.values)).values()].every((n) => n === 2));
  });

  it('visits fewer tiles with the same quads in the same order', () => {
    const ticks = Array.from({ length: 9 }, (_, i) => 0.4 + i * 0.0125);
    const mask = bakeTiles(ticks, 0.2);
    for (const t of [0.4, 0.4031, 0.4562, 0.5]) {
      const values = sampleField(moving(t));
      assert.deepEqual(quadsOf(values, mask), quadsOf(values));
    }
    assert.ok(mask.reduce((a, b) => a + b) < 0.35 * mask.length);
    const values = sampleField(moving(0));
    assert.notDeepEqual(quadsOf(values, mask), quadsOf(values), 'a mask is valid only for its interval');
  });

  it('must clear a tile when it leaves the list', () => {
    const encode = (d) => Math.round(Math.min(65535, Math.max(0, d * 65536 + 32768)));
    const decode = (v) => (v - 32768) / 65536;
    assert.ok(Math.abs(decode(encode(0.013)) - 0.013) < 1e-5);
    assert.ok(decode(0) < 0, 'a zeroed buffer reads as solid');
  });
});
