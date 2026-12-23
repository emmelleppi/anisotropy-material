import type { SoundEngine } from '@configurator/acousticMatch';
import type { AcousticModel, StrikeZone } from '@configurator/acoustics';
import { renderStrike, SAMPLE_RATE, type Strike } from './synth';

export interface RenderRequest {
  model: AcousticModel;
  strike: Strike;
  matchTo?: AcousticModel;
  matchEngine?: SoundEngine;
}

/** Identical normalized radius and azimuth even across different bell sizes.
 * The inner point is still playable on a bell-less ride. */
export function fixedContact(zone: StrikeZone, velocity: number): Strike {
  return {
    zone,
    velocity,
    radius: zone === 'bell' ? 0.12 : zone === 'bow' ? 0.54 : 0.97,
    angle: 0.65,
    take: 0,
  };
}

/** Relative loudness estimate: K-weighting at 24 kHz, integrated over the
 * first three seconds including silence. A fixed window preserves decay
 * differences. No absolute calibration or programme loudness gating. */
export function weightedEnergy(pcm: Float32Array): number {
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0,
    z1 = 0,
    z2 = 0,
    energy = 0;
  for (let i = 0; i < 3 * SAMPLE_RATE; i++) {
    const x = pcm[i] ?? 0;
    const y =
      1.487900221 * x - 2.246205468 * x1 + 0.904909123 * x2 + 1.390234605 * y1 - 0.536838481 * y2;
    const z = y - 2 * y1 + y2 + 1.980144126 * z1 - 0.980242818 * z2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    z2 = z1;
    z1 = z;
    energy += z * z;
  }
  return energy;
}

export function renderRequest(
  { model, strike, matchTo, matchEngine }: RenderRequest,
  bank?: Float32Array
): Float32Array {
  const pcm = renderStrike(model, strike, SAMPLE_RATE, bank);
  if (matchTo) {
    const target = weightedEnergy(
      renderStrike(matchTo, { ...strike, engine: matchEngine ?? strike.engine }, SAMPLE_RATE, bank)
    );
    const gain = Math.min(1, Math.sqrt(target / Math.max(1e-12, weightedEnergy(pcm))));
    for (let i = 0; i < pcm.length; i++) pcm[i]! *= gain;
  }
  return pcm;
}
