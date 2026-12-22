import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Scalar CPU reference for `docs/techniques/xpbd-soft-body.md`. A small synthetic bar, nothing used at runtime. */

const H = 1 / 360;
const MAX_STEP = 0.04;
const ROOM = { low: [-2, 0, -2], high: [2, 3, 2] };

/** A bar of cubes, five tetrahedra each, mirrored so neighbours share their face diagonals. */
function makeCage(nx = 6, ny = 2, nz = 2, cell = 0.1) {
  const id = (x, y, z) => x + (nx + 1) * (y + (ny + 1) * z);
  const rest = [];
  for (let z = 0; z <= nz; z++)
    for (let y = 0; y <= ny; y++)
      for (let x = 0; x <= nx; x++) rest.push((x - nx / 2) * cell, y * cell, (z - nz / 2) * cell);
  const tets = [];
  const split = [
    [0, 1, 2, 4],
    [3, 2, 1, 7],
    [5, 4, 7, 1],
    [6, 7, 4, 2],
    [1, 2, 4, 7],
  ];
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const flip = (x + y + z) & 1;
        const corner = (k) => id(x + ((k & 1) ^ flip), y + ((k >> 1) & 1), z + (k >> 2));
        for (const tet of split) {
          const t = tet.map(corner);
          if (volume6(rest, t) < 0) [t[0], t[1]] = [t[1], t[0]];
          tets.push(t);
        }
      }
  const edges = new Map();
  for (const t of tets)
    for (let a = 0; a < 4; a++)
      for (let b = a + 1; b < 4; b++) {
        const e = [Math.min(t[a], t[b]), Math.max(t[a], t[b])];
        edges.set(e.join(), e);
      }
  return { rest, tets, edges: [...edges.values()] };
}

function gradients(p, [a, b, c, d]) {
  const v = (i) => [0, 1, 2].map((k) => p[3 * i + k] - p[3 * a + k]);
  const [x, y, z] = [v(b), v(c), v(d)];
  const cross = (u, w) => [
    u[1] * w[2] - u[2] * w[1],
    u[2] * w[0] - u[0] * w[2],
    u[0] * w[1] - u[1] * w[0],
  ];
  const g = [cross(y, z), cross(z, x), cross(x, y)];
  return { value: x[0] * g[0][0] + x[1] * g[0][1] + x[2] * g[0][2], g };
}
function volume6(p, tet) {
  return gradients(p, tet).value;
}

class Body {
  constructor(cage, { compliance = 2e-5, relax = 0.2, bounce = 0.4, friction = 0.18 } = {}) {
    Object.assign(this, { cage, compliance: compliance / (H * H), relax, bounce, friction });
    this.volumes = cage.tets.map((t) => volume6(cage.rest, t));
    this.lengths = cage.edges.map(([a, b]) =>
      Math.hypot(...[0, 1, 2].map((k) => cage.rest[3 * a + k] - cage.rest[3 * b + k]))
    );
    const mass = new Float64Array(cage.rest.length / 3);
    cage.tets.forEach((t, i) => {
      for (const v of t) mass[v] += this.volumes[i];
    });
    const mean = mass.reduce((a, b) => a + b) / mass.length;
    this.weight = mass.map((m) => 1 / Math.max(0.7, Math.min(1.6, m / mean)));
    this.reset();
  }
  reset(height = 1) {
    this.p = Float64Array.from(this.cage.rest, (v, i) => v + (i % 3 === 1 ? height : 0));
    this.old = this.p.slice();
    this.remainder = 0;
    this.contacts = [];
  }
  throwBy(velocity, limit = 11) {
    const speed = Math.hypot(...velocity);
    const scale = Math.min(1, limit / speed) * H;
    for (let i = 0; i < this.p.length; i++) this.old[i] = this.p[i] - velocity[i % 3] * scale;
  }
  advance(dt) {
    this.remainder += Math.min(0.05, dt);
    let steps = 0;
    for (; this.remainder + 1e-10 >= H; steps++) {
      this.remainder -= H;
      this.step();
    }
    return steps;
  }
  step() {
    const { p, old, weight } = this;
    for (let i = 0; i < p.length; i++) {
      const v = (p[i] - old[i]) * 0.997;
      old[i] = p[i];
      p[i] += v - (i % 3 === 1 ? 9.81 * H * H : 0);
    }
    this.cage.edges.forEach(([a, b], e) => {
      const d = [0, 1, 2].map((k) => p[3 * a + k] - p[3 * b + k]);
      const corr = (1 - this.lengths[e] / Math.hypot(...d)) / (weight[a] + weight[b] + this.compliance);
      for (let k = 0; k < 3; k++) {
        p[3 * a + k] -= corr * weight[a] * d[k];
        p[3 * b + k] += corr * weight[b] * d[k];
      }
    });
    this.cage.tets.forEach((t, i) => {
      const { value, g } = gradients(p, t);
      const all = [[0, 1, 2].map((k) => -g[0][k] - g[1][k] - g[2][k]), ...g];
      let sum = 1e-14;
      all.forEach((v, n) => {
        sum += weight[t[n]] * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
      });
      // Hard projection near inversion, relaxed elsewhere.
      const k = ((this.volumes[i] - value) * (value < 0.25 * this.volumes[i] ? 1 : this.relax)) / sum;
      all.forEach((v, n) => {
        for (let c = 0; c < 3; c++) p[3 * t[n] + c] += k * weight[t[n]] * v[c];
      });
    });
    for (let i = 0; i < p.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const limit = Math.max(ROOM.low[j], Math.min(ROOM.high[j], p[i + j]));
        if (limit === p[i + j]) continue;
        const v = p[i + j] - old[i + j];
        p[i + j] = limit;
        old[i + j] = limit + v * (Math.abs(v) > 0.002 ? this.bounce : 0);
        for (const k of [(j + 1) % 3, (j + 2) % 3]) {
          const slide = p[i + k] - old[i + k];
          old[i + k] +=
            slide * Math.min(0.48, (Math.abs(v) * this.friction + 2e-5) / (Math.abs(slide) + 1e-8));
        }
        this.contacts.push(Math.abs(v) / H);
      }
      const speed = Math.hypot(p[i] - old[i], p[i + 1] - old[i + 1], p[i + 2] - old[i + 2]);
      if (speed > MAX_STEP)
        for (let k = i; k < i + 3; k++) old[k] = p[k] - ((p[k] - old[k]) * MAX_STEP) / speed;
    }
  }
  volumeRatio() {
    const sum = (list) => list.reduce((a, b) => a + b);
    return sum(this.cage.tets.map((t) => volume6(this.p, t))) / sum(this.volumes);
  }
  inverted() {
    return this.cage.tets.filter((t) => volume6(this.p, t) <= 0).length;
  }
}

/** Contacts stay in world space with their birth time: age is a function of the clock, not of the frames. */
class Contacts {
  constructor(capacity) {
    this.slots = new Array(capacity).fill(null);
    this.head = 0;
    this.until = 0;
  }
  add(time, plane, u, v, radius, life) {
    const near = this.slots.find(
      (s) => s && s.plane === plane && time - s.birth < 0.45 && Math.hypot(s.u - u, s.v - v) < 0.06
    );
    if (near) {
      near.radius = Math.max(near.radius, radius);
      return;
    }
    this.slots[this.head] = { plane, u, v, radius, life, birth: time };
    this.head = (this.head + 1) % this.slots.length;
    this.until = Math.max(this.until, time + life);
  }
  wetness(index, time) {
    const s = this.slots[index];
    return s ? Math.max(0, 1 - (time - s.birth) / s.life) : 0;
  }
  needsDraw(time) {
    return time < this.until;
  }
}

describe('XPBD soft body recipe', () => {
  const cage = makeCage();

  it('runs the same steps whatever the display rate', () => {
    const run = (fps) => {
      const body = new Body(cage);
      let steps = 0;
      for (let i = 0; i < fps; i++) steps += body.advance(1 / fps);
      return { steps, p: body.p };
    };
    const [a, b] = [run(30), run(120)];
    assert.equal(a.steps, 360);
    assert.equal(b.steps, 360);
    assert.deepEqual(a.p, b.p);
    assert.ok(new Body(cage).advance(10) <= 18, 'a long pause must not replay ten seconds');
  });

  it('settles with its rest volume, without inversions and inside the room', () => {
    const body = new Body(cage);
    for (let throwIndex = 0; throwIndex < 6; throwIndex++) {
      const angle = throwIndex * 1.9;
      body.throwBy([40 * Math.cos(angle), 12, 40 * Math.sin(angle)]);
      for (let i = 0; i < 40; i++) {
        body.advance(1 / 60);
        for (let k = 0; k < body.p.length; k++)
          assert.ok(body.p[k] >= ROOM.low[k % 3] && body.p[k] <= ROOM.high[k % 3]);
      }
    }
    for (let i = 0; i < 300; i++) body.advance(1 / 60);
    assert.ok(Math.abs(body.volumeRatio() - 1) < 0.05, `volume ${body.volumeRatio()}`);
    assert.equal(body.inverted(), 0);
    assert.ok(body.contacts.length > 0);
  });

  it('recovers a body flattened to 5% of its height', () => {
    const body = new Body(cage);
    for (let i = 1; i < body.p.length; i += 3) body.p[i] = 1.1 + (body.p[i] - 1.1) * 0.05;
    body.old.set(body.p);
    for (let i = 0; i < 60; i++) body.step();
    assert.ok(Math.abs(body.volumeRatio() - 1) < 0.05, `volume ${body.volumeRatio()}`);
    assert.equal(body.inverted(), 0);
  });

  it('limits the throw and resets completely', () => {
    const body = new Body(cage);
    body.throwBy([300, 0, 0]);
    assert.ok(Math.abs((body.p[0] - body.old[0]) / H - 11) < 1e-9);
    body.advance(0.05);
    body.reset();
    assert.deepEqual(body.p, new Body(cage).p);
    assert.deepEqual(body.p, body.old);
  });
});

describe('contact history recipe', () => {
  it('overwrites the oldest contact when full', () => {
    const history = new Contacts(4);
    for (let i = 0; i < 6; i++) history.add(i, 0, i, 0, 0.05, 100);
    assert.deepEqual(
      history.slots.map((s) => s.u),
      [4, 5, 2, 3]
    );
  });

  it('merges close hits and keeps the strongest', () => {
    const history = new Contacts(4);
    history.add(0, 2, 0.1, 0.1, 0.05, 5);
    history.add(0.1, 2, 0.12, 0.1, 0.09, 5);
    history.add(0.1, 3, 0.12, 0.1, 0.02, 5);
    assert.equal(history.slots.filter(Boolean).length, 2);
    assert.equal(history.slots[0].radius, 0.09);
  });

  it('dries with the clock and stops drawing', () => {
    const history = new Contacts(4);
    history.add(1, 0, 0, 0, 0.05, 4);
    assert.equal(history.wetness(0, 3), 0.5);
    assert.equal(history.wetness(0, 3), 0.5, 'a paused clock changes nothing');
    assert.equal(history.needsDraw(4.9), true);
    assert.equal(history.needsDraw(5), false);
  });
});
