/** Write the dry reference strike to stdout as 24 kHz mono float32. */
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true }, logLevel: 'silent' });
try {
  const { createSpec } = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  const { deriveShape } = await vite.ssrLoadModule('/src/configurator/profile.ts');
  const { deriveAcoustics } = await vite.ssrLoadModule('/src/configurator/acoustics.ts');
  const { decodeResiduals, renderStrike, SAMPLE_RATE } = await vite.ssrLoadModule('/src/audio/synth.ts');
  const bank = decodeResiduals(readFileSync('public/audio/residuals.bin').buffer);
  if (!bank) throw new Error('Invalid audio bank');
  const spec = createSpec();
  const model = deriveAcoustics(spec, deriveShape(spec));
  const pcm = renderStrike(model, { zone: 'edge', velocity: 0.9 }, SAMPLE_RATE, bank);
  process.stdout.write(Buffer.from(pcm.buffer));
} finally {
  await vite.close();
}
