import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/**
 * Scalar CPU reference for `docs/techniques/branching-networks.md` and `docs/techniques/packed-surface-textures.md`.
 * Synthetic shapes, nothing used at runtime.
 */

/** Arrival time along the branches. Thin sections fill more slowly. */
function arrivals(nodes, edges, root) {
  const times = nodes.map(() => Infinity);
  times[root] = 0;
  const open = new Set(nodes.keys());
  while (open.size) {
    const i = [...open].reduce((a, b) => (times[b] < times[a] ? b : a));
    open.delete(i);
    for (const [a, b] of edges) {
      if (a !== i && b !== i) continue;
      const j = a === i ? b : a;
      const length = Math.hypot(...nodes[a].p.map((v, k) => v - nodes[b].p[k]));
      const speed = Math.min(1, Math.max(0.32, Math.sqrt((nodes[a].r + nodes[b].r) / 0.02)));
      times[j] = Math.min(times[j], times[i] + length / speed);
    }
  }
  if (times.some((t) => !Number.isFinite(t))) throw new Error('Disconnected branch');
  return times;
}

/** Signed crossings above the point. Positive winding means inside, even with overlapping shells. */
function winding([x, y, z], vertices, faces) {
  let sum = 0;
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]];
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-14) continue;
    const [dx, dy] = [x - a[0], y - a[1]];
    const s = (dx * vy - dy * vx) / det;
    const t = (dy * ux - dx * uy) / det;
    if (s < 0 || t < 0 || s + t > 1) continue;
    if (a[2] + s * (b[2] - a[2]) + t * (c[2] - a[2]) > z) sum += Math.sign(det);
  }
  return sum;
}

const tetra = {
  vertices: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  faces: [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ],
};
const bend = ([x, y, z], amount) => [x + amount * z * z, y, z];

/** KTX2 without supercompression stores every level, down to blocks that cover less than one texel each. */
function blockLevels(side, block) {
  const levels = [];
  for (let size = side; size >= 1; size /= 2) levels.push(16 * Math.ceil(size / block) ** 2);
  return levels;
}
const sum = (list) => list.reduce((a, b) => a + b, 0);
const rgbaBytes = (side) =>
  sum(Array.from({ length: 1 + Math.log2(side) }, (_, l) => 4 * (side >> l) ** 2));

describe('branching network recipe', () => {
  const node = (x, y, r = 0.02) => ({ p: [x, y, 0], r });

  it('grows along the branches, not in a straight line', () => {
    // A hairpin: the tip is close to the root in space and far along the vessel.
    const nodes = [node(0, 0), node(1, 0), node(1, 0.1), node(0, 0.1), node(0, -0.5)];
    const times = arrivals(
      nodes,
      [
        [0, 1],
        [1, 2],
        [2, 3],
        [0, 4],
      ],
      0
    );
    assert.ok(times[3] > 2 && times[4] < 0.6, `tip ${times[3]}`);
  });

  it('slows down in thin sections and rejects detached pieces', () => {
    const run = (r) => arrivals([node(0, 0, r), node(1, 0, r)], [[0, 1]], 0)[1];
    assert.ok(run(0.002) > 2 * run(0.02));
    assert.throws(() => arrivals([node(0, 0), node(1, 0)], [], 0), /Disconnected/);
  });

  it('checks containment in the posed shell, not only at rest', () => {
    const inner = [0.1, 0.1, 0.7];
    assert.equal(winding(inner, tetra.vertices, tetra.faces), 1);
    assert.equal(winding([0.6, 0.6, 0.1], tetra.vertices, tetra.faces), 0);
    const check = (amount) =>
      winding(
        bend(inner, amount),
        tetra.vertices.map((v) => bend(v, amount)),
        tetra.faces
      );
    assert.equal(check(0.1), 1);
    // The interior follows the curve, the coarse shell keeps straight faces.
    assert.equal(check(0.8), 0);
  });

  it('stays inside where two shells overlap', () => {
    const shifted = tetra.vertices.map(([x, y, z]) => [x + 0.1, y, z]);
    const vertices = [...tetra.vertices, ...shifted];
    const faces = [...tetra.faces, ...tetra.faces.map((f) => f.map((i) => i + 4))];
    assert.equal(winding([0.2, 0.1, 0.2], vertices, faces), 2);
  });
});

describe('packed surface texture recipe', () => {
  it('counts GPU bytes down to the last level', () => {
    assert.equal(blockLevels(2048, 4).length, 12);
    assert.deepEqual(blockLevels(2048, 8).slice(-4), [16, 16, 16, 16]);
    const MiB = 2 ** 20;
    const astc = (side) => (3 * (sum(blockLevels(side, 8)) + sum(blockLevels(side, 4)))) / MiB;
    assert.ok(Math.abs(astc(2048) - 20) < 0.01 && Math.abs(astc(1024) - 5) < 0.01);
    assert.ok(Math.abs((6 * rgbaBytes(2048)) / MiB - 128) < 0.01);
    assert.ok(Math.abs((9 * rgbaBytes(2048)) / MiB - 192) < 0.01);
  });

  it('packs a mip chain in one image of height 2h - 1', () => {
    const height = 1024;
    let offset = 0;
    for (let h = height; h >= 1; h /= 2) offset += h;
    assert.equal(offset, 2 * height - 1);
  });

  it('rebuilds normal Z from XY within the 8 bit precision', () => {
    const quantize = (v) => (Math.round((v * 0.5 + 0.5) * 255) / 255) * 2 - 1;
    let worst = 0;
    for (let i = 0; i < 200; i++) {
      const tilt = (i / 199) * 0.9;
      const n = [Math.sin(tilt) * Math.cos(i), Math.sin(tilt) * Math.sin(i), Math.cos(tilt)];
      const [x, y] = [quantize(n[0]), quantize(n[1])];
      const m = [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))];
      worst = Math.max(worst, Math.acos(Math.min(1, m[0] * n[0] + m[1] * n[1] + m[2] * n[2])));
    }
    assert.ok(worst < 0.012, `worst angle ${worst}`);
  });
});
