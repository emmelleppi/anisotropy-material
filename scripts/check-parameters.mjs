/** Compare the hybrid output at fixed contact, velocity and take. Compare
 * band envelopes rather than PCM: shifting phase alone should not pass. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true }, logLevel: 'silent' });
try {
  const { createSpec, normalizeSpec } = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  const { deriveShape } = await vite.ssrLoadModule('/src/configurator/profile.ts');
  const { deriveAcoustics } = await vite.ssrLoadModule('/src/configurator/acoustics.ts');
  const { decodeResiduals, renderStrike, SAMPLE_RATE } = await vite.ssrLoadModule('/src/audio/synth.ts');
  const catalog = await vite.ssrLoadModule('/src/configurator/catalog.ts');
  const bank = decodeResiduals(readFileSync('public/audio/residuals.bin').buffer);
  const engine = process.argv.includes('--predictive')
    ? 'predictive'
    : process.argv.includes('--neural')
      ? 'neural'
      : 'hybrid';
  assert.ok(bank);
  const settings = {
    type: catalog.CYMBAL_TYPE_IDS,
    diameter: [14, 18, 20],
    weight: catalog.WEIGHT_CLASS_IDS,
    grams: [1200, 1450, 1800],
    bellShape: catalog.BELL_SHAPE_IDS,
    bellSize: [0, 0.5, 1],
    bellHeight: [0, 0.5, 1],
    profile: [0, 0.5, 1],
    taper: [0, 0.7, 1],
    alloy: catalog.ALLOY_IDS,
    hammerPattern: catalog.HAMMER_PATTERN_IDS,
    hammerDensity: [0, 0.5, 1],
    hammerSize: [0, 0.4, 1],
    hammerDepth: [0, 0.4, 1],
    hammerBell: [false, true],
    hammerSeed: [1, 2],
    latheTop: catalog.LATHE_STYLE_IDS,
    latheBottom: catalog.LATHE_STYLE_IDS,
    latheCoverage: catalog.LATHE_COVERAGE_IDS,
    latheRawBell: [false, true],
    finish: catalog.FINISH_IDS,
  };
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(createSpec()).sort());
  const zones = ['bell', 'bow', 'edge'];
  const cache = new Map();
  function measure(spec) {
    const key = JSON.stringify(spec);
    if (!cache.has(key)) {
      const current = normalizeSpec(spec);
      const model = deriveAcoustics(current, deriveShape(current));
      const results = zones.map((zone, i) => {
        const pcm = renderStrike(
          model,
          { zone, radius: [0.12, 0.54, 0.97][i], angle: 0.65, velocity: 0.9, engine },
          SAMPLE_RATE,
          bank
        );
        assert.ok(pcm.every(Number.isFinite));
        return envelope(pcm, SAMPLE_RATE);
      });
      cache.set(key, results);
    }
    return cache.get(key);
  }
  const failures = [];
  let pairs = 0;
  for (const [key, values] of Object.entries(settings)) {
    let closest = Infinity;
    let label;
    for (const [i, value] of values.entries()) {
      const a = measure(key === 'type' ? createSpec(value) : { ...createSpec(), [key]: value });
      for (const other of values.slice(0, i)) {
        const b = measure(key === 'type' ? createSpec(other) : { ...createSpec(), [key]: other });
        const scores = zones.map((_, j) => distance(a[j], b[j]));
        const score = Math.max(...scores);
        pairs++;
        if (score < closest) {
          closest = score;
          label = `${other}/${value}: ${scores.map((x) => x.toFixed(2)).join('  ')}`;
        }
        if (!(score >= 0.35)) failures.push(`${key}: ${other}/${value}`);
      }
    }
    console.log(key.padEnd(16), label);
  }
  console.log(`${pairs} pairs · closest per field · bell / bow / edge · RMS band difference (dB)`);
  assert.deepEqual(failures, [], 'Nearly identical in all three zones');
  // Keep the subtle edge response audible above the variation introduced
  // by a different take at rest, without requiring every zone to change.
  const spec = createSpec();
  const ref = measure(spec)[2];
  const model = deriveAcoustics(spec, deriveShape(spec));
  const spread = Math.max(
    ...[1, 2, 3, 4, 5].map((take) => {
      const pcm = renderStrike(
        model,
        { zone: 'edge', radius: 0.97, angle: 0.65, velocity: 0.9, take, engine },
        SAMPLE_RATE,
        bank
      );
      return distance(ref, envelope(pcm, SAMPLE_RATE));
    })
  );
  console.log(`Edge · largest take difference ${spread.toFixed(2)} dB`);
  for (const key of ['profile', 'taper', 'hammerDepth', 'hammerSize']) {
    const score = distance(ref, measure({ ...spec, [key]: spec[key] + 0.1 })[2]);
    console.log(`  ${key} +0.10 · ${score.toFixed(2)} dB`);
    assert.ok(score > spread, `${key} change masked by take variation`);
  }
} finally {
  await vite.close();
}

function envelope(pcm, rate) {
  const result = [];
  for (const f of [125, 250, 500, 1000, 2000, 4000, 8000]) {
    // Constant-Q bandpass, about one octave wide.
    const omega = (2 * Math.PI * f) / rate;
    const alpha = Math.sin(omega) / (2 * Math.SQRT2);
    const gain = alpha / (1 + alpha);
    const a = (2 * Math.cos(omega)) / (1 + alpha);
    const b = (1 - alpha) / (1 + alpha);
    let y1 = 0,
      y2 = 0,
      start = 0;
    for (const seconds of [0.06, 0.25, 0.8, 1.8, 3]) {
      const end = Math.round(seconds * rate);
      let energy = 0;
      for (let i = start; i < end; i++) {
        const y = gain * ((pcm[i] ?? 0) - (pcm[i - 2] ?? 0)) + a * y1 - b * y2;
        y2 = y1;
        y1 = y;
        energy += y * y;
      }
      result.push(energy / (end - start));
      start = end;
    }
  }
  const peak = Math.max(...result);
  return result.map((p) => 10 * Math.log10(Math.max(1e-5, p / peak)));
}

function distance(a, b) {
  return Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0) / a.length);
}
