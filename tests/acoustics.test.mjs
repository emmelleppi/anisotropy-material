import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from 'vite';

let vite;
let specs;
let profile;
let acoustics;
let synth;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  specs = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  profile = await vite.ssrLoadModule('/src/configurator/profile.ts');
  acoustics = await vite.ssrLoadModule('/src/configurator/acoustics.ts');
  synth = await vite.ssrLoadModule('/src/audio/synth.ts');
});

after(() => vite?.close());

const RATE = 44100;
const modelOf = (type, patch = {}) => {
  const spec = { ...specs.createSpec(type), ...patch };
  return acoustics.deriveAcoustics(spec, profile.deriveShape(spec));
};
const frequencies = (model) =>
  Array.from({ length: model.modeCount }, (_, i) => model.modes[i * acoustics.MODE_STRIDE]);

/** Energy-weighted mean frequency of a slice, from zero crossings of the differentiated signal. */
function brightnessOf(pcm, from, to) {
  let num = 0;
  let den = 0;
  for (let n = Math.floor(from * RATE) + 1; n < Math.floor(to * RATE); n++) {
    const d = pcm[n] - pcm[n - 1];
    num += d * d;
    den += pcm[n] * pcm[n];
  }
  // For a sinusoid of frequency f, |x'|² / |x|² = (2·sin(πf/rate))²
  return (Math.asin(Math.min(1, Math.sqrt(num / den) / 2)) * RATE) / Math.PI;
}

/** Goertzel power of one frequency over the first second. */
function powerAt(pcm, f) {
  const k = 2 * Math.cos((2 * Math.PI * f) / RATE);
  let s1 = 0;
  let s2 = 0;
  for (let n = 0; n < RATE; n++) {
    const s = pcm[n] + k * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - k * s1 * s2;
}

describe('deriveAcoustics', () => {
  it('places the low modes of an 18" thin crash where they were measured', () => {
    // Rossing: f(m, 0) ≈ c·m^1.73 with c ≈ 10 Hz, i.e. (3,0) near 64 Hz on a measured 18" crash
    const model = modelOf('crash', { diameter: 18, weight: 'light', hammerPattern: 'none' });
    const c = model.pitch / 2 ** 1.73;
    assert.ok(c > 7 && c < 14, `c = ${c}`);
    const third = c * 3 ** 1.73;
    assert.ok(third > 45 && third < 95, `(3,0) = ${third}`);
  });

  it('lowers the pitch with diameter and raises it with weight and profile', () => {
    assert.ok(modelOf('crash', { diameter: 20 }).pitch < modelOf('crash', { diameter: 16 }).pitch);
    assert.ok(modelOf('crash', { weight: 'heavy' }).pitch > modelOf('crash', { weight: 'light' }).pitch);
    assert.ok(modelOf('crash', { profile: 0.9 }).pitch > modelOf('crash', { profile: 0.1 }).pitch);
  });

  it('rings longer when larger and heavier, shorter when raw, sandblasted or deeply hammered', () => {
    const crash = modelOf('crash').sustain;
    assert.ok(modelOf('ride').sustain > crash);
    assert.ok(modelOf('splash').sustain < crash);
    assert.ok(modelOf('china').sustain < crash);
    assert.ok(modelOf('crash', { latheTop: 'none' }).sustain < crash);
    assert.ok(modelOf('crash', { finish: 'sandblasted' }).sustain < crash);
    assert.ok(
      modelOf('crash', { hammerDepth: 1 }).sustain < modelOf('crash', { hammerDepth: 0 }).sustain
    );
  });

  it('is brighter in B8 and darker unlathed', () => {
    const b20 = modelOf('crash').brightness;
    assert.ok(modelOf('crash', { alloy: 'b8' }).brightness > b20);
    assert.ok(modelOf('crash', { latheTop: 'none' }).brightness < b20);
  });

  it('makes thin crashes and chinas washier than heavy rides', () => {
    const ride = modelOf('ride', { weight: 'heavy' }).washiness;
    assert.ok(modelOf('crash', { weight: 'light' }).washiness > ride * 1.5);
    assert.ok(modelOf('china').washiness > modelOf('crash').washiness);
  });

  it('keeps the mode bank affordable, sorted and inside the audible band', () => {
    for (const type of ['splash', 'hihat', 'crash', 'ride', 'china']) {
      const model = modelOf(type);
      const fs = frequencies(model);
      assert.ok(
        model.modeCount > 150 && model.modeCount <= 24 * 18 + 7,
        `${type}: ${model.modeCount} modes`
      );
      assert.ok(
        fs.every((f, i) => Number.isFinite(f) && f > 10 && f < 15000 && (i === 0 || f >= fs[i - 1]))
      );
      assert.ok(model.duration >= 1.2 && model.duration <= 7);
    }
  });

  it('gives the bell its own partials, loud on the bell and faint on the edge', () => {
    const loudest = (model, zoneIndex) => {
      let best = 0;
      for (let i = 0; i < model.modeCount; i++) {
        best = Math.max(best, model.modes[i * acoustics.MODE_STRIDE + 2 + zoneIndex]);
      }
      return best;
    };
    const ride = modelOf('ride');
    const flat = modelOf('ride', { bellShape: 'none' });
    assert.ok(loudest(ride, 0) >= 3, 'bell strike on a ride');
    assert.ok(loudest(flat, 0) < 1.5, 'a flat ride has no bell to ring');
  });

  it('keeps near-degenerate mode pairs on a pressed cymbal, the source of slow beating', () => {
    const spread = (model) => {
      const fs = frequencies(model).filter((f) => f < 600);
      let closest = Infinity;
      for (let i = 1; i < fs.length; i++) closest = Math.min(closest, fs[i] / fs[i - 1] - 1);
      return closest;
    };
    assert.ok(spread(modelOf('crash', { hammerPattern: 'none' })) < 0.006);
  });
});

describe('renderStrike', () => {
  it('returns clean, bounded, deterministic audio for every zone', () => {
    const model = modelOf('crash');
    for (const zone of acoustics.STRIKE_ZONES) {
      const started = performance.now();
      const pcm = synth.renderStrike(model, { zone, velocity: 0.9 }, RATE);
      const ms = performance.now() - started;
      assert.equal(pcm.length, Math.floor(model.duration * RATE));
      let peak = 0;
      for (const v of pcm) {
        assert.ok(Number.isFinite(v));
        peak = Math.max(peak, Math.abs(v));
      }
      assert.ok(peak > 0.5 && peak <= 0.86, `${zone}: peak ${peak}`);
      assert.ok(Math.abs(pcm[pcm.length - 1]) === 0, 'tail is faded out');
      assert.ok(ms < 4000, `${zone}: ${ms.toFixed(0)} ms to render`);
      assert.deepEqual(synth.renderStrike(model, { zone, velocity: 0.9 }, RATE), pcm);
    }
  });

  it('plays softer hits quieter', () => {
    const model = modelOf('crash');
    const peak = (velocity) =>
      synth
        .renderStrike(model, { zone: 'bow', velocity }, RATE)
        .reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak(0.3) < peak(0.9) * 0.7);
  });

  it('opens up into a bright wash on a hard edge crash, and stays a ping on a soft bow hit', () => {
    const model = modelOf('crash', { weight: 'light' });
    const crash = synth.renderStrike(model, { zone: 'edge', velocity: 1 }, RATE);
    const ping = synth.renderStrike(model, { zone: 'bow', velocity: 0.3 }, RATE);
    const crashBright = brightnessOf(crash, 0.08, 0.5);
    const pingBright = brightnessOf(ping, 0.08, 0.5);
    assert.ok(
      crashBright > pingBright * 1.3,
      `crash ${crashBright.toFixed(0)} Hz vs ping ${pingBright.toFixed(0)} Hz`
    );
  });

  it('lets the high end build up after a crash instead of starting at full', () => {
    const model = modelOf('crash', { weight: 'light' });
    const crash = synth.renderStrike(model, { zone: 'edge', velocity: 1 }, RATE);
    const energy = (from, to) => {
      let e = 0;
      for (let n = Math.floor(from * RATE) + 1; n < Math.floor(to * RATE); n++)
        e += (crash[n] - crash[n - 1]) ** 2;
      return e / (to - from);
    };
    // High-frequency energy (differentiated signal) right after the click vs once the wash is in
    assert.ok(energy(0.03, 0.09) > energy(0.004, 0.012), 'the wash should swell in');
  });

  it('rings the bell partial when struck on the bell, not on the edge', () => {
    const spec = specs.createSpec('ride');
    const shape = profile.deriveShape(spec);
    const model = acoustics.deriveAcoustics(spec, shape);
    const bellPitch = (1850 * shape.centerThickness) / shape.bellRadius ** 2;
    const share = (zone) => {
      const pcm = synth.renderStrike(model, { zone, velocity: 0.7 }, RATE);
      let total = 0;
      for (let n = 0; n < RATE; n++) total += pcm[n] * pcm[n];
      return powerAt(pcm, bellPitch) / total;
    };
    assert.ok(share('bell') > share('edge') * 20, `bell ${share('bell')} vs edge ${share('edge')}`);
  });

  it('makes a darker sound from an unlathed cymbal', () => {
    const render = (patch) =>
      synth.renderStrike(modelOf('crash', patch), { zone: 'edge', velocity: 0.9 }, RATE);
    assert.ok(brightnessOf(render({ latheTop: 'none' }), 0.1, 0.6) < brightnessOf(render({}), 0.1, 0.6));
  });
});
