import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createServer } from 'vite';

let vite;
let specs;
let profile;
let acoustics;
let synth;
let bank;
let comparison;
let hammer;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  specs = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  profile = await vite.ssrLoadModule('/src/configurator/profile.ts');
  acoustics = await vite.ssrLoadModule('/src/configurator/acoustics.ts');
  synth = await vite.ssrLoadModule('/src/audio/synth.ts');
  comparison = await vite.ssrLoadModule('/src/audio/comparison.ts');
  hammer = await vite.ssrLoadModule('/src/configurator/hammerResponse.ts');
  bank = synth.decodeResiduals(readFileSync('public/audio/residuals.bin').buffer);
});

after(() => vite?.close());

const RATE = 44100;
const modelOf = (type, patch = {}) => {
  const spec = { ...specs.createSpec(type), ...patch };
  return acoustics.deriveAcoustics(spec, profile.deriveShape(spec));
};
const frequencies = (model) =>
  Array.from({ length: model.modeCount }, (_, i) => model.modes[i * acoustics.MODE_STRIDE]);

describe('predictive response', () => {
  it('loads all build presets with their recorded listing medians and bounded responses', async () => {
    const { specFromQuery, specToQuery } = await vite.ssrLoadModule('/src/configurator/urlState.ts');
    const { buildResponse } = await vite.ssrLoadModule('/src/audio/buildResponse.ts');
    const builds = JSON.parse(readFileSync('scripts/assets/zildjianBuilds.json'));
    const presets = JSON.parse(readFileSync('src/configurator/buildPresets.json'));
    assert.equal(new Set(presets.map((p) => p.query)).size, 80);
    for (const { id, query } of presets) {
      const spec = specFromQuery(query);
      assert.equal(specToQuery(spec, '?view=top&sound=predictive'), query);
      assert.equal(spec.grams, builds[id].grams);
      const eq = buildResponse(modelOf(spec.type, spec));
      assert.ok(eq);
      assert.equal(!!eq.bell, spec.type === 'ride');
      for (const curve of [eq, eq.bow, eq.bell].filter(Boolean)) {
        for (const layer of [curve.soft, curve.middle, curve.hard]) {
          assert.equal(layer.length, 6);
          assert.ok(layer.every((row) => row.length === 7 && row.every((db) => Math.abs(db) <= 18)));
        }
      }
    }
  });

  it('predicts without a reference and falls back to Neural outside supported contacts', () => {
    for (const [type, patch, zone, underside, active] of [
      ['ride', {}, 'bell', false, true],
      ['ride', {}, 'bow', false, true],
      ['crash', {}, 'edge', false, true],
      ['splash', {}, 'edge', false, true],
      ['crash', {}, 'bow', false, false],
      ['ride', {}, 'edge', true, false],
      ['ride', { bellShape: 'none' }, 'edge', false, false],
      ['crash', { alloy: 'b8' }, 'edge', false, false],
      ['china', {}, 'edge', false, false],
      ['ride', { diameter: 24 }, 'edge', false, false],
      ['splash', { diameter: 6 }, 'edge', false, false],
    ]) {
      const model = modelOf(type, patch);
      const contact = { ...comparison.fixedContact(zone, 0.55), underside };
      const render = (engine) =>
        synth.renderStrike(model, { ...contact, engine }, synth.SAMPLE_RATE, bank);
      const pcm = render('predictive');
      assert.ok(pcm.every(Number.isFinite));
      model.reference = undefined;
      assert.deepEqual(render('predictive'), pcm);
      const dry = render('neural');
      assert.equal(
        pcm.some((v, i) => v !== dry[i]),
        active,
        `${type} ${zone}`
      );
    }
  });
});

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
  it('uses the coupled shell grids and covers all eight bending branches', () => {
    const rows = JSON.parse(readFileSync('src/configurator/shellModes.json', 'utf8'));
    const ratios = JSON.parse(readFileSync('src/configurator/shellSensitivity.json', 'utf8'));
    assert.equal(rows.length, 256);
    for (let i = 0; i < rows.length; i++) {
      assert.equal(rows[i].length, 146);
      assert.equal(rows[i][0] * 8 + rows[i][1], i);
      assert.ok(rows[i].slice(2, 47).every((v) => v > 0 && Number.isFinite(v)));
      assert.equal(ratios[i].length, 56);
      assert.equal(ratios[i][4], 1);
    }
    const ratio = (profile) =>
      modelOf('crash', { profile, weight: 'heavy' }).pitch / modelOf('crash', { profile }).pitch;
    assert.ok(Math.abs(ratio(0) - ratio(1)) > 0.01);
    assert.deepEqual([...modelOf('crash').bandRates], [1, 1, 1, 1]);
  });

  it('projects actual hammer marks onto individual modes and the strike location', () => {
    const spec = specs.createSpec();
    const shape = profile.deriveShape(spec);
    const withDent = (r) =>
      acoustics.deriveAcoustics(spec, shape, {
        count: 1,
        data: new Float32Array([r * shape.radius, 0, 0.011, 1, 1, 0]),
        maxDepth: 0.0003,
        radius: 0.011,
      });
    const inner = withDent(0.42),
      outer = withDent(0.95);
    assert.ok(hammer.dentDepth(outer.marks, 0.95, 0) > 0.00029);
    assert.equal(hammer.dentDepth(outer.marks, 0.95, Math.PI), 0);
    assert.notDeepEqual(frequencies(inner), frequencies(outer));
  });
  it('changes shell branches independently with the geometry', () => {
    const branch = (model, m, n) => {
      for (let o = 0; o < model.modes.length; o += acoustics.MODE_STRIDE) {
        if (model.modes[o + 5] === m && model.modes[o + 6] === n) return model.modes[o];
      }
      throw new Error(`Missing (${m},${n}) mode`);
    };
    const base = modelOf('crash');
    const large = modelOf('crash', { bellSize: 1 });
    assert.ok(branch(large, 2, 0) > branch(base, 2, 0));
    assert.ok(branch(large, 2, 1) < branch(base, 2, 1));
    assert.ok(modelOf('crash', { latheBottom: 'wide' }).pitch < base.pitch);
    assert.ok(modelOf('crash', { latheBottom: 'fine' }).pitch > base.pitch);
  });

  it('keeps dormant controls out of the acoustic model', () => {
    for (const [fixed, inactive] of [
      [{ bellShape: 'none' }, { bellHeight: 1, bellSize: 0, hammerBell: true, latheRawBell: true }],
      [
        { hammerPattern: 'none' },
        { hammerSeed: 19, hammerBell: true, hammerDensity: 0, hammerSize: 1, hammerDepth: 0 },
      ],
      [{ latheTop: 'none' }, { latheCoverage: 'bands', latheRawBell: true }],
      [{ latheCoverage: 'edge' }, { latheRawBell: true }],
    ])
      assert.deepEqual(modelOf('crash', fixed), modelOf('crash', { ...fixed, ...inactive }));
  });

  it('maps contact on the turned face independently of the underside', () => {
    const full = modelOf('crash');
    const under = modelOf('crash', { latheBottom: 'none' });
    assert.deepEqual(full.contact, under.contact);
    assert.ok(under.trebleDb < full.trebleDb);
    const raw = modelOf('crash', { latheRawBell: true });
    assert.ok(raw.contact[6] < full.contact[6]);
    assert.equal(raw.contact[50], full.contact[50]);
    const bands = modelOf('crash', { latheCoverage: 'bands' });
    assert.equal(bands.contact[6], bands.contact[22]);
    assert.notEqual(bands.contact[6], bands.contact[14]);
  });
  it('interpolates the baked modes with taper and changes their radial nodes', () => {
    const models = [0, 0.35, 0.7, 1].map((taper) => modelOf('crash', { taper }));
    assert.ok(Math.abs(models[2].pitch - 38.106) < 0.02);
    assert.ok(Math.abs(models[1].pitch - (models[0].pitch + models[2].pitch) / 2) < 0.02);
    const displacements = models.map((m) => {
      for (let o = 0; o < m.modes.length; o += acoustics.MODE_STRIDE) {
        if (m.modes[o + 5] === 2 && m.modes[o + 6] === 0) {
          const angle = -m.modes[o + 7] / 2;
          assert.ok(Math.abs(acoustics.excitation(m, o, 0.7, angle + Math.PI / 4, 0)) < 1e-6);
          const x = m.hole + ((1 - m.hole) * 3) / 16;
          return acoustics.excitation(m, o, x, angle, 0) / acoustics.excitation(m, o, 1, angle, 0);
        }
      }
      throw new Error('Missing (2,0) mode');
    });
    assert.deepEqual(
      displacements.map((v) => Math.round(v * 1000)),
      [-19, -17, -15, -12]
    );
  });

  it('changes bell resonance with the height and shape of the cup', () => {
    const flat = modelOf('ride', { bellShape: 'none' });
    assert.equal(flat.bellPitch, 0);
    assert.ok(
      modelOf('ride', { bellHeight: 1 }).bellPitch > modelOf('ride', { bellHeight: 0 }).bellPitch
    );
    assert.notEqual(modelOf('ride', { bellShape: 'cone' }).bellPitch, modelOf('ride').bellPitch);
  });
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

describe('hybrid playback', () => {
  it('reconstructs the entire signal through a flat match filter', async () => {
    const { matchResponse } = await vite.ssrLoadModule('/src/audio/spectrum.ts');
    const x = Float32Array.from({ length: 3231 }, (_, i) => Math.cos(i * 0.071));
    const out = x.slice();
    const flat = Array.from({ length: 6 }, () => Array(7).fill(0));
    matchResponse(out, { eq: { hard: flat, soft: flat, hardVelocity: 0.9 }, mix: 1 }, 24000, 0.6, 1);
    assert.ok(out.every((v, i) => Math.abs(v - x[i]) < 1e-6));
  });
  it('matches each shared B8 preset, preserves the other zones and falls back outside the kit', async () => {
    const { specFromQuery } = await vite.ssrLoadModule('/src/configurator/urlState.ts');
    const presets = JSON.parse(readFileSync('public/audio/paiste/matches.json', 'utf8'));
    const play = (model, zone, engine, velocity = 0.9, underside = false) =>
      synth.renderStrike(
        model,
        { ...comparison.fixedContact(zone, velocity), engine, underside },
        synth.SAMPLE_RATE,
        bank
      );
    for (const [id, preset] of Object.entries(presets)) {
      const spec = specFromQuery(preset.query);
      const model = modelOf(spec.type, spec);
      assert.equal(model.reference.eq.id, id);
      assert.equal(model.reference.mix, 1);
      assert.equal(model.reference.eq.query, preset.query);
      for (const { velocity } of Object.values(preset.layers)) {
        const pcm = play(model, 'edge', 'matched', velocity / 100);
        assert.ok(pcm.every((x) => Number.isFinite(x) && Math.abs(x) <= 0.85));
        assert.ok(distance(pcm, play(model, 'edge', 'neural', velocity / 100)) > 0.001);
        assert.deepEqual(pcm, play(model, 'edge', 'matched', velocity / 100));
      }
      assert.deepEqual(play(model, 'bow', 'matched'), play(model, 'bow', 'neural'));
      assert.deepEqual(
        play(model, 'edge', 'matched', 0.8, true),
        play(model, 'edge', 'neural', 0.8, true)
      );
      const nearby = modelOf(spec.type, { ...spec, profile: spec.profile + 0.1 });
      assert.ok(nearby.reference.mix < 1 && nearby.reference.mix > 0.95);
      assert.equal(modelOf(spec.type, { ...spec, alloy: 'b15' }).reference, undefined);
    }
    const ride = modelOf('ride', { alloy: 'b12' });
    assert.deepEqual(play(ride, 'edge', 'matched'), play(ride, 'edge', 'neural'));
  });
  it('resolves every Zildjian SKU from the physical controls alone', async () => {
    const { specFromQuery } = await vite.ssrLoadModule('/src/configurator/urlState.ts');
    const { acousticMatch } = await vite.ssrLoadModule('/src/configurator/acousticMatch.ts');
    const measured = JSON.parse(readFileSync('scripts/assets/zildjianLevels.json', 'utf8'));
    const curves = JSON.parse(readFileSync('src/configurator/zildjianEQ.json', 'utf8'));
    assert.equal(new Set(curves.map((eq) => eq.id)).size, 93);
    assert.equal(curves.length, measured.length);
    for (const eq of curves) {
      const item = measured.find((m) => m.id === eq.id);
      const spec = specFromQuery(eq.query);
      assert.equal(item.model, eq.model);
      assert.equal(item.type, spec.type);
      assert.equal(item.diameter, spec.diameter);
      const match = acousticMatch(spec);
      assert.equal(match.eq.id, eq.id);
      assert.equal(match.mix, 1);
      assert.equal(Boolean(eq.bell && eq.bow), spec.type === 'ride');
      for (const zone of item.zones) {
        const curve = zone === 'edge' ? eq : eq[zone];
        for (const layer of [curve.soft, curve.hard, ...(curve.middle ? [curve.middle] : [])]) {
          assert.equal(layer.length, 6);
          assert.ok(
            layer.every(
              (row) => row.length === 7 && row.every((x) => Number.isFinite(x) && Math.abs(x) <= 18)
            )
          );
        }
      }
    }
  });
  it('applies ride EQ across the top only and keeps crash bells dry', async () => {
    const { matchPresets } = await vite.ssrLoadModule('/src/configurator/acousticMatch.ts');
    for (const id of ['142867', '158833']) {
      const { spec } = matchPresets.find((p) => p.id === id);
      const model = modelOf(spec.type, spec);
      for (const zone of ['bell', 'bow', 'edge']) {
        const play = (engine, underside = false) =>
          synth.renderStrike(
            model,
            { ...comparison.fixedContact(zone, 0.55), engine, underside },
            synth.SAMPLE_RATE,
            bank
          );
        const pcm = play('matched');
        assert.ok(pcm.every((x) => Number.isFinite(x) && Math.abs(x) <= 0.85));
        if (spec.type === 'ride' || zone === 'edge') assert.ok(distance(pcm, play('neural')) > 0.001);
        else assert.deepEqual(pcm, play('neural'));
        assert.deepEqual(play('matched', true), play('neural', true));
      }
    }
  });
  it('reproduces the quantized PyTorch decoder for an interpolated articulation', async () => {
    const { neuralPower } = await vite.ssrLoadModule('/src/audio/neuralWash.ts');
    const w = new Float32Array(13);
    assert.ok(neuralPower(w).every((x) => x === 0));
    w[0] = Math.sqrt(0.3);
    w[1] = Math.sqrt(0.7);
    const power = neuralPower(w);
    assert.equal(power.length, 470 * 64);
    assert.ok(power.every((x) => Number.isFinite(x) && x >= 0));
    for (const [bin, expected] of [
      [1, 1.3589e-5],
      [8, 1.3071e-5],
      [17, 1.1843e-5],
    ]) {
      assert.ok(Math.abs(power[31 * 64 + bin] / expected - 1) < 0.001);
    }
  });
  it('generates its own wash, retaining the modal fallback without a bank', () => {
    const model = modelOf('crash');
    const strike = comparison.fixedContact('edge', 0.9);
    const play = (data, neural) =>
      synth.renderStrike(
        model,
        { ...strike, engine: neural ? 'neural' : 'hybrid' },
        synth.SAMPLE_RATE,
        data
      );
    const clean = bank.slice();
    const size = bank.length / 13;
    for (let i = 0; i < 13; i++) clean.fill(0, i * size + 121440, (i + 1) * size);
    assert.deepEqual(play(clean, true), play(bank, true));
    assert.ok(distance(play(bank, true), play(bank, false)) > 0.001);
    assert.deepEqual(play(undefined, true), play(undefined, false));
  });
  it('matches the two engines at the same contact without losing their timbres', () => {
    const model = modelOf('ride');
    const play = (neural) =>
      comparison.renderRequest(
        {
          model,
          matchTo: model,
          strike: { ...comparison.fixedContact('bell', 0.575), engine: neural ? 'neural' : 'hybrid' },
          matchEngine: neural ? 'hybrid' : 'neural',
        },
        bank
      );
    const a = play(false),
      b = play(true);
    assert.ok(distance(a, b) > 0.001);
    assert.ok(Math.abs(comparison.weightedEnergy(a) / comparison.weightedEnergy(b) - 1) < 1e-5);
    assert.deepEqual(b, play(true));
  });
  it('keeps neural strikes finite across articulations, strength and motion', () => {
    for (const type of ['crash', 'ride', 'china', 'hihat', 'splash']) {
      const model = modelOf(type);
      for (const [zone, v] of [
        ['bell', 0.1],
        ['bow', 0.575],
        ['edge', 1],
      ]) {
        const pcm = synth.renderStrike(
          model,
          { zone, velocity: v, engine: 'neural', take: 3, ringing: 1 },
          synth.SAMPLE_RATE,
          bank
        );
        const peak = pcm.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
        assert.ok(peak > 0.05 && peak <= 0.85, `${type} ${zone} ${peak}`);
        assert.equal(Math.abs(pcm.at(-1)), 0);
      }
    }
  });
  it('loads thirteen decomposed takes and rejects stale or incomplete downloads', () => {
    assert.equal(bank?.length, 13 * (1440 + 5 * synth.SAMPLE_RATE + 64 * 470));
    assert.equal(synth.decodeResiduals(new ArrayBuffer(bank.length + 4)), undefined);
    assert.equal(synth.decodeResiduals(new ArrayBuffer(840000)), undefined);
    assert.equal(synth.decodeResiduals(new ArrayBuffer(16)), undefined);
  });
  const hit = (patch, spec = {}) =>
    synth.renderStrike(
      modelOf('crash', spec),
      { zone: 'bow', velocity: 0.9, radius: 0.55, angle: 0.4, ...patch },
      synth.SAMPLE_RATE,
      bank
    );
  function distance(a, b) {
    let delta = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) delta += (a[i] - b[i]) ** 2;
    return Math.sqrt(delta / Math.min(a.length, b.length));
  }
  it('responds continuously inside a zone and across the former edge threshold', () => {
    const bow = hit({});
    assert.ok(distance(bow, hit({ radius: 0.61 })) > 0.001);
    assert.ok(distance(bow, hit({ angle: 1.2 })) > 0.001);
    assert.ok(distance(hit({ radius: 0.799999 }), hit({ radius: 0.800001, zone: 'edge' })) < 0.0001);
    assert.ok(distance(bow, hit({ angle: 0.4 + 2 * Math.PI })) < 0.0001);
  });
  it('uses the cut on the struck face for the attack', () => {
    const bottom = { underside: true };
    assert.deepEqual(hit({}), hit(bottom));
    const raw = { latheBottom: 'none' };
    assert.ok(distance(hit({}, raw), hit(bottom, raw)) > 0.0001);
  });
  it('varies consecutive attacks and responds to energy from earlier strikes', () => {
    const bow = hit({});
    assert.ok(distance(bow, hit({ take: 1 })) > 0.001);
    assert.ok(distance(bow, hit({ ringing: 1 })) > 0.0001);
    assert.deepEqual(bow, hit({}));
  });
  it('tracks the phase and position of previous hits and forgets decayed modes', () => {
    const model = modelOf('crash');
    const memory = new synth.StrikeMemory(model);
    const rest = memory.hit(Infinity, 0.97, 0.2, 0.9);
    assert.ok(rest.every((x) => x === 0));
    const motion = memory.hit(0.08, 0.97, 0.2, 0.9);
    assert.ok(motion.some((x) => Math.abs(x) > 0.05));
    assert.ok(distance(hit({ motion }), hit({})) > 0.0001);
    const elsewhere = new synth.StrikeMemory(model);
    elsewhere.hit(Infinity, 0.12, 0.2, 0.9);
    assert.notDeepEqual(elsewhere.hit(0.08, 0.97, 0.2, 0.9), motion);
    assert.ok(memory.hit(25, 0.97, 0.2, 0.9).every((x) => x === 0));
  });

  it('isolates the transient, tonal layer and stochastic wash', () => {
    const track = 1440 + 5 * synth.SAMPLE_RATE + 64 * 470;
    const model = modelOf('crash');
    const render = (data) =>
      synth.renderStrike(model, { zone: 'edge', velocity: 0.9 }, synth.SAMPLE_RATE, data);
    const base = render(bank);
    for (const [a, b] of [
      [0, 1440],
      [1440, 121440],
      [121440, track],
    ]) {
      const muted = bank.slice();
      muted.fill(0, a, b);
      assert.ok(distance(base, render(muted)) > 0.001);
    }
  });
  it('matches loudness by attenuating the louder voice at a repeatable point', () => {
    const strike = comparison.fixedContact('edge', 0.9);
    const a = modelOf('crash'),
      b = modelOf('ride', { weight: 'heavy' });
    const play = (model, matchTo) => comparison.renderRequest({ model, matchTo, strike }, bank);
    const energy = comparison.weightedEnergy;
    const target = Math.min(energy(play(a)), energy(play(b)));
    assert.ok(target > 0);
    assert.ok(Math.abs(energy(play(a, b)) / target - 1) < 1e-5);
    assert.ok(Math.abs(energy(play(b, a)) / target - 1) < 1e-5);
    assert.deepEqual(play(a), play(a));
  });
  it('changes the hybrid crash with alloy, weight and dynamics', () => {
    const strike = { radius: 0.97, zone: 'edge' };
    const crash = hit(strike);
    for (const spec of [{ alloy: 'b8' }, { alloy: 'b10' }, { weight: 'heavy' }]) {
      assert.ok(distance(crash, hit(strike, spec)) > 0.01);
    }
    const soft = hit({ ...strike, velocity: 0.25 });
    const peak = (pcm) => pcm.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    assert.ok(peak(soft) < 0.5 * peak(crash));
    assert.ok(peak(crash) < 0.86);
    assert.equal(Math.abs(crash.at(-1)), 0);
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
