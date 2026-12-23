/** Write dry strikes to stdout as 24 kHz mono float32, one per configuration. */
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
  const compare = process.argv[2] === '--compare';
  const instrument = process.argv[2] === '--instrument';
  const configs = compare
    ? [
        { latheBottom: 'fine' },
        { latheBottom: 'wide' },
        { finish: 'traditional' },
        { finish: 'brilliant' },
      ]
    : instrument
      ? [{}]
      : [{ alloy: process.argv[2] ?? 'b20' }];
  for (const patch of configs) {
    const spec = { ...createSpec(instrument ? process.argv[3] : 'crash'), ...patch };
    const model = deriveAcoustics(spec, deriveShape(spec));
    const pcm = renderStrike(
      model,
      {
        zone: instrument ? process.argv[4] : 'edge',
        velocity: instrument ? 0.575 : 0.9,
        angle: compare ? 0.65 : 0,
        skipFit: process.argv.includes('--dry-fit'),
      },
      SAMPLE_RATE,
      bank
    );
    if (compare) {
      const clip = new Float32Array(SAMPLE_RATE * 4);
      clip.set(pcm.subarray(0, SAMPLE_RATE * 3.75));
      for (let i = 0; i < SAMPLE_RATE * 0.25; i++)
        clip[SAMPLE_RATE * 3.75 - 1 - i] *= i / (SAMPLE_RATE * 0.25);
      process.stdout.write(Buffer.from(clip.buffer));
    } else process.stdout.write(Buffer.from(pcm.buffer));
  }
} finally {
  await vite.close();
}
