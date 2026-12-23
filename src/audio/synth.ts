import type { SoundEngine } from '@configurator/acousticMatch';
import { contactDb } from '@configurator/acousticSurface';
import { type AcousticModel, excitation, MODE_STRIDE, type StrikeZone } from '@configurator/acoustics';
import { dentDepth } from '@configurator/hammerResponse';
import { buildResponse } from './buildResponse';
import curves from './crashFit.json';
import { shapeResponse } from './neuralWash';
import { addSpectrum, matchResponse } from './spectrum';

export { decodeResiduals, SAMPLE_RATE } from './spectrum';

export interface Strike {
  zone: StrikeZone;
  velocity: number;
  /** Local contact coordinates in radii and radians. Omit for a reference strike. */
  radius?: number;
  angle?: number;
  underside?: boolean;
  /** Energy remaining from recent hits of this same instrument. */
  ringing?: number;
  /** Signed modal velocity at the instant of impact, indexed like the model. */
  motion?: Float32Array;
  take?: number;
  engine?: SoundEngine;
  /** Offline calibration renders bypass their own fitted corrections. */
  skipFit?: boolean;
  /** Render the neural wash without its learned response during training. */
  skipResponse?: boolean;
}

const TAU = Math.PI * 2;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** A broad tilt and level envelope relative to the reference hit, fitted on
 * separate takes. Keep the bell, bow and non-recorded metals independent. */
function applyFit(out: Float32Array, model: AcousticModel, amount: number, rate: number): void {
  if (!amount || model.type !== 'crash' || model.alloy === 'brass' || model.alloy === 'nickelSilver')
    return;
  const b10 = model.alloy === 'b10' ? 1 : model.alloy === 'b12' ? 0.8 : model.alloy === 'b15' ? 0.5 : 0;
  const a = curves[model.alloy === 'b8' ? 2 : 0]!,
    b = curves[1]!;
  const alpha = 1 - Math.exp((-TAU * 650) / rate);
  const step = rate / 10;
  const gain = (i: number, j: number) =>
    10 ** ((amount * ((1 - b10) * a[j]![i]! + b10 * b[j]![i]!)) / 20);
  const impact = gain(0, 2);
  let low = 0;
  let shelf = gain(0, 0),
    level = gain(0, 1);
  let start = 0;
  for (let i = 0; start < out.length; i++) {
    const k = Math.min(a[0]!.length - 1, i);
    const end = Math.min(out.length, Math.round((i + 0.5) * step));
    const ds = (gain(k, 0) - shelf) / (end - start),
      dl = (gain(k, 1) - level) / (end - start);
    for (let n = start; n < end; n++) {
      low += alpha * (out[n]! - low);
      const attack = n < step * 0.55 ? 1 + (impact - 1) * (1 - smooth(step * 0.24, step * 0.55, n)) : 1;
      out[n] = attack * level * (low + shelf * (out[n]! - low));
      shelf += ds;
      level += dl;
    }
    start = end;
  }
}
/** Advance a damped complex amplitude per mode only at impacts. The older
 * voices still sound, so return only the coupling to the new contact. */
export class StrikeMemory {
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  constructor(private readonly model: AcousticModel) {
    this.re = new Float32Array(model.modeCount);
    this.im = new Float32Array(model.modeCount);
  }
  hit(seconds: number, x: number, angle: number, velocity: number): Float32Array {
    const m = this.model;
    const bell = m.bell ? 1 - smooth(m.bell * 0.75, m.bell * 1.25, x) : 0;
    const motion = new Float32Array(m.modeCount);
    for (let i = 0; i < m.modeCount; i++) {
      const o = i * MODE_STRIDE;
      const t60 = m.modes[o + 1]!;
      const phase = seconds < t60 ? TAU * m.modes[o]! * seconds : 0;
      const loss = seconds < t60 ? Math.exp((-Math.log(1000) * seconds) / t60) : 0;
      const c = Math.cos(phase) * loss,
        s = Math.sin(phase) * loss;
      const a = this.re[i]! * c - this.im[i]! * s;
      this.im[i] = this.im[i]! * c + this.re[i]! * s;
      const coupling = excitation(m, o, x, angle, bell);
      motion[i] = Math.tanh(12 * a * coupling);
      this.re[i] = clamp(a + coupling * velocity, -2, 2);
    }
    return motion;
  }
}

/** Drive-dependent transfer through an intermediate band delays the wash. */
function cascadeEnvelopes(length: number, rate: number, drive: number): [Float32Array, Float32Array] {
  const body = new Float32Array(length);
  const wash = new Float32Array(length);
  let low = 1;
  let mid = 0;
  let high = 0;
  const cascade = 12 + 26 * drive;
  const dissipation = Math.exp(-3.2 / rate);
  for (let n = 0; n < length; n++) {
    const transfer = Math.min(low, (low * low * drive * 9) / rate);
    low -= transfer;
    mid += transfer;
    const spread = Math.min(mid, (mid * cascade) / rate);
    mid -= spread;
    high = (high + spread) * dissipation;
    body[n] = Math.sqrt(low);
    wash[n] = Math.sqrt(high + 0.12 * mid);
  }
  return [body, wash];
}

/** A bounded subset of the bank is integrated per hit. Stratifying in frequency
 * keeps the same oscillators when the contact moves across a nodal line. */
export function renderStrike(
  model: AcousticModel,
  strike: Strike,
  sampleRate: number,
  bank?: Float32Array
): Float32Array {
  const velocity = clamp(strike.velocity, 0.05, 1);
  const neural =
    strike.engine === 'neural' || strike.engine === 'matched' || strike.engine === 'predictive';
  const x = clamp(
    strike.radius ?? (strike.zone === 'bell' ? model.bell * 0.55 : strike.zone === 'edge' ? 0.97 : 0.6),
    model.hole,
    1
  );
  const angle = strike.angle ?? 0;
  const bell = model.bell ? 1 - smooth(model.bell * 0.75, model.bell * 1.25, x) : 0;
  const edge = smooth(0.65, 0.95, x);
  const depth = dentDepth(model.marks, x, angle);
  const skip = strike.underside ? model.bottomSkip : model.topSkip;
  const pit = skip ? smooth(0.7 * skip, 1.9 * skip, depth) : 0;
  const force =
    (velocity ** 2 + 0.34 * (strike.ringing ?? 0)) *
    model.washiness *
    (0.14 + 0.86 * edge) *
    (1 - 0.8 * bell);
  const drive = clamp(force * (0.25 + 0.75 * smooth(0.04, 0.65, force)) * (1 + depth * 420), 0, 2);
  const variation = Math.sin((strike.take ?? 0) * 2.4 + model.seed * 0.3);
  const length = Math.floor(model.duration * sampleRate);
  const out = new Float32Array(length);
  const [body, wash] = cascadeEnvelopes(length, sampleRate, drive);
  const modes = model.modes;
  const cutoff = 1400 + 8500 * velocity;
  let energy = 0;
  for (let i = 0; i < model.modeCount; i++) {
    const o = i * MODE_STRIDE;
    const f = modes[o]!;
    const m = modes[o + 5]!;
    const branch = modes[o + 6]!;
    const cup = m < 0;
    // Keep both members of each selected pair even when frequencies cross.
    // The first branch carries the rim response. Higher branches are thinned
    // by modal identity so a tiny slider change can't reshuffle the whole bank.
    const stride = cup || branch === 0 ? 1 : branch < 8 && m < 32 ? 3 : 5;
    // Sample across each frequency family (m + 2n), not every fifth family.
    if (f >= sampleRate * 0.45 || (m + branch) % stride !== 0) continue;
    const motion = strike.motion?.[i] ?? 0;
    const gain = excitation(model, o, x, angle, bell) * Math.sqrt(stride) * (1 - 0.32 * motion);
    const high = smooth(1000, 2800, f);
    const direct = (1 - 0.8 * high) / Math.hypot(1, f / cutoff);
    const scattered = high * drive * ((bank ? 0.32 : 0.9) + model.brightness * 0.3);
    energy += gain * gain;
    const t60 = modes[o + 1]!;
    const count = Math.min(length, Math.floor(t60 * sampleRate));
    const decay = Math.exp(-Math.log(1000) / (sampleRate * t60));
    const attack = Math.exp(-1 / (sampleRate * (0.0007 + 0.006 * high)));
    const omega = (TAU * f) / sampleRate;
    // Amplitude-dependent initial glide. Re-evaluate the oscillator every block
    // with an analytic phase to keep block boundaries continuous.
    const shift = (cup ? 0.0004 : 0.014) * drive * (1 + 0.18 * variation + 0.4 * motion);
    const tau = 0.065 * sampleRate;
    const phase = (m + 17 * branch) * 2.39996 + variation * 0.28;
    let envelope = 1;
    let onset = 1;
    for (let start = 0; start < count; start += 512) {
      const end = Math.min(start + 512, count);
      const a = Math.exp(-start / tau);
      const w = omega * (1 + (shift * tau * (a - Math.exp(-end / tau))) / (end - start));
      const p = phase + omega * (start + shift * tau * (1 - a));
      const k = 2 * Math.cos(w);
      let s1 = Math.sin(p - w);
      let s2 = Math.sin(p - 2 * w);
      for (let n = start; n < end; n++) {
        const s = k * s1 - s2;
        s2 = s1;
        s1 = s;
        out[n]! += s * gain * (envelope - onset) * (direct * body[n]! + scattered * wash[n]!);
        envelope *= decay;
        onset *= attack;
      }
    }
  }

  // The recorded bell is strongly pitched on its own. Leave room for its
  // inharmonic partials instead of masking them with the lowest cup mode.
  const bodyLevel = bank
    ? (0.09 - 0.058 * bell + 0.145 * edge) * (model.type === 'hihat' ? 0.45 : 1)
    : 0.15 + 0.11 * bell + 0.085 * edge;
  const scale = bodyLevel / Math.sqrt(Math.max(energy, 0.01));
  for (let n = 0; n < length; n++) out[n]! *= scale;
  const weights = bank
    ? addSpectrum(
        out,
        bank,
        model,
        sampleRate,
        bell,
        edge,
        velocity,
        variation,
        drive,
        model.seed + 7919 * (strike.take ?? 0),
        neural
      )
    : undefined;
  // Stick contact and broadband turbulent component. Seeded for repeatable comparisons.
  let state = (model.seed + 97 * (strike.take ?? 0)) | 0;
  let previous = 0;
  const hiss = (bank ? 0.006 : 0.16) * drive * (1 + model.brightness * 0.6);
  // The tool changes both the initial contact (local, struck face) and how
  // quickly high frequencies disappear (both faces). Apply to the combined
  // signal so the recorded wash follows the working of the metal as well.
  const cut = strike.underside ? model.bottomContactDb : contactDb(model.contact, x);
  const local = cut - (cut + 5.2) * pit - depth * 4000;
  const split = 1 - Math.exp((-TAU * 1700) / sampleRate);
  const tail = 10 ** (clamp(model.trebleDb * 1.6 - 6 * bell * model.bellLoss, -12, 6) / 20);
  const attack = 10 ** (clamp(model.trebleDb + 0.65 * local, -14, 6) / 20);
  const relax = Math.exp(-1 / (sampleRate * 0.19));
  let transient = attack - tail;
  let base = 0;
  let peak = 0;
  for (let n = 0; n < length; n++) {
    state = (Math.imul(1664525, state) + 1013904223) | 0;
    const white = state / 2147483648;
    const contact = Math.max(0, 1 - n / (sampleRate * 0.004));
    const stick = (0.08 + bell * 0.1 - edge * 0.06) * velocity * contact ** 2 * Math.min(1, n / 4);
    out[n]! += (white - previous) * (stick + hiss * wash[n]! * body[n]!);
    base += split * (out[n]! - base);
    out[n]! += (out[n]! - base) * (tail + transient - 1);
    transient *= relax;
    previous = white;
  }
  if (bank && !strike.skipFit) applyFit(out, model, edge, sampleRate);
  if (weights && neural && !strike.skipResponse) {
    shapeResponse(out, weights, sampleRate);
    const predicted =
      strike.engine === 'predictive' && !strike.underside ? buildResponse(model) : undefined;
    const response = predicted
      ? { eq: predicted, mix: 1 }
      : strike.engine === 'matched'
        ? model.reference
        : undefined;
    if (response && (edge > 0 || response.eq.bow) && !strike.underside) {
      matchResponse(out, response, sampleRate, velocity, edge, bell);
      // The zero-phase filter can move the impact into the first sample.
      for (let i = 0; i < 5; i++) out[i]! *= i / 5;
    }
  }
  for (let n = 0; n < length; n++) peak = Math.max(peak, Math.abs(out[n]!));
  const gain = (0.84 * velocity ** 0.82) / Math.max(peak, 0.001);
  const fade = sampleRate * 0.075;
  for (let n = 0; n < length; n++) out[n]! *= gain * Math.min(1, (length - 1 - n) / fade);
  return out;
}
