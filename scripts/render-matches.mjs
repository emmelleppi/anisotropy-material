/** Render dry Neural candidates for offline matching. Keep the same contact
 * as Play A/B and check that each candidate can be loaded via a shared URL. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true }, logLevel: 'silent' });
try {
  const { normalizeSpec } = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  const { deriveShape } = await vite.ssrLoadModule('/src/configurator/profile.ts');
  const { deriveAcoustics } = await vite.ssrLoadModule('/src/configurator/acoustics.ts');
  const { acousticMatch } = await vite.ssrLoadModule('/src/configurator/acousticMatch.ts');
  const { specFromQuery, specToQuery } = await vite.ssrLoadModule('/src/configurator/urlState.ts');
  const { fixedContact } = await vite.ssrLoadModule('/src/audio/comparison.ts');
  const { decodeResiduals, renderStrike, SAMPLE_RATE } = await vite.ssrLoadModule('/src/audio/synth.ts');
  const bank = decodeResiduals(readFileSync('public/audio/residuals.bin').buffer);
  assert.ok(bank);
  const directory = process.argv[2];
  const {
    candidates,
    velocities,
    zones = ['edge'],
    eq,
    corrections,
    engine,
    exclude,
  } = await json(process.stdin);
  const contacts = zones.flatMap((zone) => velocities.map((v) => fixedContact(zone, v)));
  const results = candidates.map((patch, i) => {
    const spec = normalizeSpec(patch);
    for (const [k, v] of Object.entries(patch)) assert.equal(spec[k], v, k);
    const query = specToQuery(spec, '?view=top&sound=matched');
    assert.deepEqual(specFromQuery(query), spec);
    const shape = deriveShape(spec);
    const model = deriveAcoustics(spec, shape);
    if (exclude) model.reference = acousticMatch(spec, new Set(exclude[i]));
    const response = corrections?.[i] ?? eq;
    if (response) model.reference = { eq: response, mix: 1 };
    for (const [j, contact] of contacts.entries()) {
      const pcm = renderStrike(
        model,
        { ...contact, engine: response ? 'matched' : (engine ?? 'neural') },
        SAMPLE_RATE,
        bank
      );
      assert.ok(pcm.every(Number.isFinite));
      writeFileSync(join(directory, `${i}-${j}.pcm`), Buffer.from(pcm.buffer));
    }
    return { query, grams: Math.round(shape.mass * 1000), spec, build: model.build };
  });
  process.stdout.write(JSON.stringify(results));
} finally {
  await vite.close();
}
