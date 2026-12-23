import { contactDb } from '@configurator/acousticSurface';
import { type AcousticModel, excitation, MODE_STRIDE, type StrikeZone } from '@configurator/acoustics';

export interface Strike {
  zone: StrikeZone;
  velocity: number;
  /** Local contact coordinates in radii and radians. Omit for a reference strike. */
  radius?: number;
  angle?: number;
  underside?: boolean;
  /** Energy remaining from recent hits of this same instrument. */
  ringing?: number;
  take?: number;
}

export const SAMPLE_RATE = 24000;
const TRACK = SAMPLE_RATE * 5;
const TAU = Math.PI * 2;
// 600 Hz shelf, fitted to power centroids of the first ten AKG C414 takes
// per 18" crash. Intermediate bronzes interpolate the B20 and B10 settings.
const CRASH_SHELF_DB = { b20: -1, b15: -2, b12: -2.6, b10: -3, b8: -7, brass: 0, nickelSilver: 0 };
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** See scripts/assets/bake_audio.py. Decode once per voice, outside the audio thread. */
export function decodeResiduals(bytes?: ArrayBuffer): Float32Array | undefined {
  if (bytes?.byteLength !== 7 * TRACK) return undefined;
  const table = Float32Array.from({ length: 256 }, (_, i) => {
    const v = i > 127 ? i - 256 : i;
    return (Math.sign(v) * (256 ** (Math.abs(v) / 127) - 1)) / 255;
  });
  const encoded = new Uint8Array(bytes);
  const decoded = new Float32Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) decoded[i] = table[encoded[i]!]!;
  return decoded;
}

/** Smoothly crossfade neighbouring contacts. The three crash recordings are
 * individual 18" instruments, not measurements of the alloys in isolation. */
function addResidual(
  out: Float32Array,
  bank: Float32Array,
  model: AcousticModel,
  rate: number,
  bell: number,
  edge: number,
  velocity: number,
  variation: number
): void {
  const pitch = model.rate * (1 + variation * 0.008);
  const weights = new Float32Array(7);
  const cymbal = (1 - bell) * edge;
  const crash = cymbal * (0.06 + 0.94 * velocity ** 1.5);
  if (model.type === 'china') weights[5] = crash;
  else if (model.alloy === 'b8') weights[2] = crash;
  else {
    // Interpolate the power of independent takes for unrecorded intermediate
    // tin fractions. Brass and nickel silver still use the neutral B20 bed.
    const b10 =
      model.alloy === 'b10' ? 1 : model.alloy === 'b12' ? 0.8 : model.alloy === 'b15' ? 0.5 : 0;
    weights[0] = crash * Math.sqrt(1 - b10);
    weights[1] = crash * Math.sqrt(b10);
  }
  weights[3] = (1 - bell) * (1 - edge) * 0.84;
  weights[4] = bell * 0.68;
  weights[6] = cymbal * (0.04 + 0.06 * Math.max(0, model.brightness));
  // Compensate for decay already present in the recording. Bound extension
  // so a long-sustaining configuration cannot amplify the room noise floor.
  const decay = Math.exp(-Math.max(-0.2, 6 / model.sustain - 1) / rate);
  const lp = 1 - Math.exp((-TAU * (1700 + 8500 * velocity ** 2)) / rate);
  for (let j = 0; j < weights.length; j++) {
    if (!weights[j]) continue;
    const step = (pitch * SAMPLE_RATE) / rate;
    const end = Math.min(out.length, Math.floor((TRACK - 1) / step));
    const offset = j * TRACK;
    let level = weights[j]!;
    let filtered = 0;
    for (let n = 0; n < end; n++) {
      const p = n * step;
      const i = Math.floor(p);
      const a = bank[offset + i]!;
      filtered += lp * (a + (bank[offset + i + 1]! - a) * (p - i) - filtered);
      out[n]! += filtered * level;
      level *= decay;
    }
  }
}

/** A two-reservoir approximation to nonlinear broadening. Energy flows from the
 * driven modes into the wash faster at large deflections. The recordings carry
 * the finer, chaotic structure that this reduced system cannot resolve. */
function cascadeEnvelopes(length: number, rate: number, drive: number): [Float32Array, Float32Array] {
  const body = new Float32Array(length);
  const wash = new Float32Array(length);
  let low = 1;
  let high = 0;
  const dissipation = Math.exp(-3.2 / rate);
  for (let n = 0; n < length; n++) {
    const transfer = Math.min(low, (low * low * drive * 9) / rate);
    low -= transfer;
    high = (high + transfer) * dissipation;
    body[n] = Math.sqrt(low);
    wash[n] = Math.sqrt(high);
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
  const x = clamp(
    strike.radius ?? (strike.zone === 'bell' ? model.bell * 0.55 : strike.zone === 'edge' ? 0.97 : 0.6),
    model.hole,
    1
  );
  const angle = strike.angle ?? 0;
  const bell = model.bell ? 1 - smooth(model.bell * 0.75, model.bell * 1.25, x) : 0;
  const edge = smooth(0.65, 0.95, x);
  const drive = clamp(
    (velocity ** 2 + 0.24 * (strike.ringing ?? 0)) *
      model.washiness *
      (0.14 + 0.86 * edge) *
      (1 - 0.8 * bell),
    0,
    2
  );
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
    const stride = cup || (branch === 0 && m <= 18) ? 1 : branch < 4 && m <= 18 ? 3 : 5;
    // Sample across each frequency family (m + 2n), not every fifth family.
    if (f >= sampleRate * 0.45 || (m + branch) % stride !== 0) continue;
    const gain = excitation(model, o, x, angle, bell) * Math.sqrt(stride);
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
    const shift = (cup ? 0.0004 : 0.014) * drive * (1 + 0.18 * variation);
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

  const scale = (0.15 + 0.11 * bell) / Math.sqrt(Math.max(energy, 0.01));
  for (let n = 0; n < length; n++) out[n]! *= scale;
  if (bank) addResidual(out, bank, model, sampleRate, bell, edge, velocity, variation);
  // Stick contact and broadband turbulent component. Seeded for repeatable comparisons.
  let state = (model.seed + 97 * (strike.take ?? 0)) | 0;
  let previous = 0;
  const hiss = (bank ? 0.006 : 0.16) * drive * (1 + model.brightness * 0.6);
  // Match the opening of the recorded 18" crashes. The bow and bell use
  // different microphones, so leave those contacts out of this correction.
  const correction = bank && model.type === 'crash' ? edge : 0;
  const shelfGain = 10 ** ((CRASH_SHELF_DB[model.alloy] * correction) / 20) - 1;
  const shelfSplit = 1 - Math.exp((-TAU * 600) / sampleRate);
  let shelfLow = 0;
  const corner = 2400 * model.rate * (0.6 + 0.45 * velocity) * (1 + 0.4 * (model.brightness - 0.236));
  const lowpass = 1 - Math.exp((-TAU * corner) / sampleRate);
  let low = 0;
  // The tool changes both the initial contact (local, struck face) and how
  // quickly high frequencies disappear (both faces). Apply to the combined
  // signal so the recorded wash follows the working of the metal as well.
  const local = strike.underside ? model.bottomContactDb : contactDb(model.contact, x);
  const split = 1 - Math.exp((-TAU * 1700) / sampleRate);
  const tail = 10 ** (clamp(model.trebleDb * 1.6, -12, 6) / 20);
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
    low += lowpass * (out[n]! - low);
    out[n]! += correction * (low - out[n]!);
    base += split * (out[n]! - base);
    out[n]! += (out[n]! - base) * (tail + transient - 1);
    shelfLow += shelfSplit * (out[n]! - shelfLow);
    out[n]! += shelfGain * (out[n]! - shelfLow);
    transient *= relax;
    previous = white;
    peak = Math.max(peak, Math.abs(out[n]!));
  }
  const gain = (0.84 * velocity ** 0.82) / Math.max(peak, 0.001);
  const fade = sampleRate * 0.075;
  for (let n = 0; n < length; n++) out[n]! *= gain * Math.min(1, (length - 1 - n) / fade);
  return out;
}
