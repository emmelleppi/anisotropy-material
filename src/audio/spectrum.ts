import type { ResponseEQ } from '@configurator/acousticMatch';
import type { AcousticModel } from '@configurator/acoustics';
import { neuralPower } from './neuralWash';

export const SAMPLE_RATE = 24000;
const ATTACK = 1440;
const TONE = SAMPLE_RATE * 5;
const BANDS = 64;
const FRAMES = 470;
const TRACK = ATTACK + TONE + FRAMES * BANDS;
const TRACKS = 13;
const N = 512;
const HOP = N / 2;
const TAU = 2 * Math.PI;
// Corrections relative to the default geometry of each recorded family.
// The splash borrows a crash layer, so its pitch still scales from the crash.
const reference = {
  crash: { sustain: 5.7, rates: [1, 1, 1, 1] },
  splash: { sustain: 5.7, rates: [1, 1, 1, 1] },
  ride: { sustain: 6.7, rates: [0.916, 0.914, 0.915, 0.904] },
  china: { sustain: 3.07, rates: [2.173, 1.173, 1.258, 1.154] },
  hihat: { sustain: 2.8, rates: [1.714, 1.661, 1.833, 1.849] },
};

/** CYM2: companded impact, tonal waveform, then RMS magnitude envelopes.
 * A stale or incomplete download must leave the modal voice playable. */
export function decodeResiduals(bytes?: ArrayBuffer): Float32Array | undefined {
  if (bytes?.byteLength !== 4 + TRACKS * TRACK || new DataView(bytes).getUint32(0) !== 0x43594d32)
    return;
  const table = Float32Array.from({ length: 256 }, (_, i) => {
    const v = i > 127 ? i - 256 : i;
    return (Math.sign(v) * (256 ** (Math.abs(v) / 127) - 1)) / 255;
  });
  const src = new Uint8Array(bytes, 4);
  const data = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) data[i] = table[src[i]!]!;
  return data;
}

const sin = Float32Array.from({ length: 4096 }, (_, i) => Math.sin((TAU * i) / 4096));
const windowGain = Float32Array.from({ length: N }, (_, i) => Math.sin((Math.PI * i) / N));
const reversed = Uint16Array.from({ length: N }, (_, i) => {
  let k = 0;
  for (let bit = 1; bit < N; bit *= 2) k = 2 * k + Number(Boolean(i & bit));
  return k;
});

/** Unnormalised inverse FFT. Input pairs are already bit-reversed and
 * conjugate symmetric. The offline magnitude scale includes 1/N. */
function inverse(real: Float32Array, imag: Float32Array): void {
  for (let size = 2; size <= N; size *= 2) {
    const half = size / 2;
    for (let i = 0; i < N; i += size) {
      for (let j = 0; j < half; j++) {
        const k = j * (4096 / size),
          c = sin[k + 1024]!,
          s = sin[k]!;
        const p = i + j,
          q = p + half;
        const u = real[q]! * c - imag[q]! * s,
          v = real[q]! * s + imag[q]! * c;
        real[q] = real[p]! - u;
        imag[q] = imag[p]! - v;
        real[p]! += u;
        imag[p]! += v;
      }
    }
  }
}

/** Apply measured residual gains to the complete dry strike. Two positive
 * transforms with conjugation between them give a real round trip. Sine
 * windows sum to unity when squared and overlapped by half a frame. */
export function matchResponse(
  out: Float32Array,
  reference: { eq: ResponseEQ; mix: number },
  rate: number,
  velocity: number,
  edge: number,
  bell = 0
): void {
  const { eq, mix } = reference;
  const soft = eq.softVelocity ?? 0.25;
  const hard = Math.max(0, Math.min(1, (velocity - soft) / (eq.hardVelocity - soft)));
  const levelAt = (curve: typeof eq.bow, i: number, j: number) => {
    if (!curve) return 0;
    const lo = curve.soft[i]![j]!;
    const hi = curve.hard[i]![j]!;
    const mid = curve.middle?.[i]?.[j];
    if (mid === undefined) return lo * (1 - hard) + hi * hard;
    return hard < 0.5 ? lo + (mid - lo) * 2 * hard : mid + (hi - mid) * (2 * hard - 1);
  };
  const times = [0.03, 0.13, 0.35, 0.75, 1.4, 2.15];
  const boundaries = [250, 500, 1000, 2000, 4000, 6000];
  const gains = eq.hard.map((row, i) => {
    const db = row.map(
      (_, j) =>
        levelAt(eq, i, j) * edge +
        levelAt(eq.bow, i, j) * (1 - edge - bell) +
        levelAt(eq.bell, i, j) * bell
    );
    return Float32Array.from({ length: HOP + 1 }, (_, k) => {
      const hz = (k * rate) / N;
      let level = db[0]!;
      for (let j = 0; j < boundaries.length; j++) {
        const t = Math.max(0, Math.min(1, (hz / boundaries[j]! - 0.88) / 0.24));
        level += (db[j + 1]! - db[j]!) * t;
      }
      return 10 ** ((level * mix) / 20);
    });
  });
  const source = out.slice();
  out.fill(0);
  const real = new Float32Array(N),
    imag = new Float32Array(N);
  const re = new Float32Array(N),
    im = new Float32Array(N);
  let a = 0;
  for (let start = -HOP; start < out.length; start += HOP) {
    const t = (start + HOP) / rate;
    while (a < times.length - 2 && t > times[a + 1]!) a++;
    const w = Math.min(1, Math.max(0, (t - times[a]!) / (times[a + 1]! - times[a]!)));
    imag.fill(0);
    for (let i = 0; i < N; i++) real[reversed[i]!] = (source[start + i] ?? 0) * windowGain[i]!;
    inverse(real, imag);
    for (let i = 0; i < N; i++) {
      const bin = Math.min(i, N - i);
      const scale = (gains[a]![bin]! * (1 - w) + gains[a + 1]![bin]! * w) / N;
      re[reversed[i]!] = real[i]! * scale;
      im[reversed[i]!] = -imag[i]! * scale;
    }
    inverse(re, im);
    for (let i = Math.max(0, -start); i < Math.min(N, out.length - start); i++)
      out[start + i]! += re[i]! * windowGain[i]!;
  }
}

function recordedPower(bank: Float32Array, weights: Float32Array): Float32Array {
  const power = new Float32Array(BANDS * FRAMES);
  for (let j = 0; j < TRACKS; j++) {
    const w = weights[j]!;
    if (!w) continue;
    const start = j * TRACK + ATTACK + TONE;
    for (let i = 0; i < power.length; i++) power[i]! += (w * bank[start + i]!) ** 2;
  }
  return power;
}

/** Retune groups of bands by the computed shell ratios; the opening and
 * decay are independent of pitch. */
function washSpectrum(
  power: Float32Array,
  model: AcousticModel,
  drive: number,
  rates: Float32Array
): Float32Array {
  const result = new Float32Array(power.length);
  for (let b = 0; b < BANDS; b++) {
    const f = ((b + 0.5) * SAMPLE_RATE) / (2 * BANDS);
    const band = Math.max(0, Math.min(2.999, Math.log2(f / 430)));
    const i = Math.floor(band);
    const shift = (rates[i]! + (rates[i + 1]! - rates[i]!) * (band - i)) ** 0.36;
    const source = Math.max(0, (b + 0.5) / shift - 0.5);
    const left = Math.floor(source);
    if (left >= BANDS) continue;
    const brightness = f / (f + 1800);
    const loss = Math.max(
      -0.22,
      reference[model.type].sustain / model.sustain - 1 - 0.055 * model.trebleDb * brightness
    );
    const decay = Math.exp((-loss * HOP) / SAMPLE_RATE);
    let level = 1 / Math.sqrt(shift);
    for (let frame = 0; frame < FRAMES; frame++) {
      const time = (frame * HOP) / SAMPLE_RATE;
      const onset = 1 + (Math.min(1.45, drive) - 0.89) * 0.46 * Math.exp(-time / 0.35);
      const p = Math.min(FRAMES - 1, frame * onset);
      const k = Math.floor(p);
      const a = k * BANDS + left;
      const c = Math.min(k + 1, FRAMES - 1) * BANDS + left;
      const right = left === BANDS - 1 ? 0 : 1;
      const v0 = power[a]! + (power[a + right]! - power[a]!) * (source - left);
      const v1 = power[c]! + (power[c + right]! - power[c]!) * (source - left);
      result[frame * BANDS + b] = level * Math.sqrt(Math.max(0, v0 + (v1 - v0) * (p - k)));
      level *= decay;
    }
  }
  return result;
}

function renderWash(spectrum: Float32Array, seed: number): Float32Array {
  const data = new Float32Array(TONE);
  const real = new Float32Array(N),
    imag = new Float32Array(N);
  for (let frame = 0; frame < FRAMES; frame++) {
    real[0] = imag[0] = real[1] = imag[1] = 0;
    for (let bin = 1; bin < HOP; bin++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      const phase = seed >>> 20;
      const magnitude = spectrum[frame * BANDS + ((bin - 1) >> 2)]!;
      const a = reversed[bin]!,
        b = reversed[N - bin]!;
      real[a] = real[b] = magnitude * sin[(phase + 1024) & 4095]!;
      imag[a] = magnitude * sin[phase]!;
      imag[b] = -imag[a]!;
    }
    inverse(real, imag);
    const start = (frame - 1) * HOP;
    for (let i = Math.max(0, -start); i < Math.min(N, TONE - start); i++)
      data[start + i]! += real[i]! * windowGain[i]!;
  }
  return data;
}

/** Low-pass the tonal mix before upward transposition. Two cascaded
 * Butterworth sections approach unity as the rate approaches 1. */
function tonalMix(bank: Float32Array, weights: Float32Array, step: number): Float32Array {
  const data = new Float32Array(TONE);
  for (let j = 0; j < TRACKS; j++) {
    const w = weights[j]!;
    if (!w) continue;
    const start = j * TRACK + ATTACK;
    for (let i = 0; i < TONE; i++) data[i]! += w * bank[start + i]!;
  }
  if (step <= 1) return data;
  const k = Math.tan((Math.PI * 0.5) / step);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const gain = k * k * norm,
    a = 2 * (1 - k * k) * norm,
    b = -(1 - Math.SQRT2 * k + k * k) * norm;
  for (let pass = 0; pass < 2; pass++) {
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = 0; i < TONE; i++) {
      const x = data[i]!;
      const y = gain * (x + 2 * x1 + x2) + a * y1 + b * y2;
      data[i] = y;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
    }
  }
  return data;
}

function sample(data: Float32Array, offset: number, p: number): number {
  const i = Math.floor(p);
  const a = data[offset + i]!;
  return a + (data[offset + i + 1]! - a) * (p - i);
}

/** The three crash takes are individual instruments. Intermediate bronzes
 * interpolate their powers. The other five instruments have two dynamics. */
function mix(model: AcousticModel, bell: number, edge: number, velocity: number): Float32Array {
  const w = new Float32Array(TRACKS);
  const hard = Math.max(0, Math.min(1, (velocity - 0.25) / 0.65));
  const add = (track: number, level: number) => {
    w[track]! += level * Math.sqrt(hard);
    w[track + 5]! += level * Math.sqrt(1 - hard);
  };
  if (model.type === 'hihat') {
    add(7, 0.65 + 0.35 * edge);
    return w;
  }
  add(4, bell);
  add(3, (1 - bell) * (1 - edge) * 0.84);
  const crash = (1 - bell) * edge * (0.14 + 0.86 * velocity ** 1.25);
  if (model.type === 'ride') {
    add(3, crash * 0.68);
    add(6, crash * 0.44);
  } else if (model.type === 'china') add(5, crash);
  else if (model.type === 'splash') add(6, crash);
  else {
    const b10 =
      model.alloy === 'b10' ? 1 : model.alloy === 'b12' ? 0.8 : model.alloy === 'b15' ? 0.5 : 0;
    if (model.alloy === 'b8') w[2] = crash;
    else {
      w[0] = crash * Math.sqrt(1 - b10);
      w[1] = crash * Math.sqrt(b10);
    }
    add(6, crash * (1 - hard) * 0.42);
  }
  return w;
}

export function addSpectrum(
  out: Float32Array,
  bank: Float32Array,
  model: AcousticModel,
  rate: number,
  bell: number,
  edge: number,
  velocity: number,
  variation: number,
  drive: number,
  seed: number,
  neural: boolean
): Float32Array {
  const weights = mix(model, bell, edge, velocity);
  const ref = reference[model.type];
  const rates = model.bandRates.map((v, i) => v / ref.rates[i]!);
  const power = neural ? neuralPower(weights) : recordedPower(bank, weights);
  const wash = renderWash(washSpectrum(power, model, drive, rates), seed);
  const step = SAMPLE_RATE / rate;
  const cup = Math.max(0.65, Math.min(1.55, (model.bellPitch / 670) ** 0.4));
  const pitch =
    (rates[0]! ** 0.28 * rates[1]! ** 0.34 * (1 - bell) + cup * bell) * (1 + variation * 0.003);
  const decay = Math.exp(
    -Math.max(-0.18, ref.sustain / model.sustain - pitch + bell * model.bellLoss) / rate
  );
  const washGain = 0.28 + 0.76 * Math.sqrt(Math.min(1.6, drive)) + (1 - edge) * 0.46;
  const lp = 1 - Math.exp((-TAU * (1600 + 14000 * velocity ** 2 + (1 - edge) * 9000)) / rate);
  const tone = tonalMix(bank, weights, step * pitch);
  let filtered = 0;
  let level = 1;
  const end = Math.min(out.length, Math.floor((TONE - 1) / step));
  for (let n = 0; n < end; n++) {
    const p = n * step;
    const blend = Math.max(0, Math.min(1, (p - 480) / 950));
    const tonePos = p * pitch;
    let y = sample(wash, 0, p) * washGain * blend;
    if (tonePos < TONE - 1) y += blend * level * sample(tone, 0, tonePos);
    if (blend < 1) {
      for (let j = 0; j < TRACKS; j++) {
        const w = weights[j]!;
        if (w) y += w * (1 - blend) * sample(bank, j * TRACK, p);
      }
    }
    filtered += lp * (y - filtered);
    out[n]! += filtered;
    level *= decay;
  }
  return weights;
}
