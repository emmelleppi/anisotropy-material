import { type AcousticModel, MODE_STRIDE, STRIKE_ZONES, type StrikeZone } from '@configurator/acoustics';

export interface Strike {
  zone: StrikeZone;
  /** 0 (barely touched) .. 1 (full crash) */
  velocity: number;
}

/** Modes above this take part in the energy cascade of a hard hit. */
const CASCADE_FLOOR = 1200;
/** Share of the plate each zone throws into the cascade: an edge crash far more than a ride tip. */
const ZONE_CASCADE: Record<StrikeZone, number> = { bell: 0.25, bow: 0.45, edge: 1 };
/** Level of the stick contact noise per zone. */
const ZONE_CLICK: Record<StrikeZone, number> = { bell: 1.2, bow: 1, edge: 0.5 };
/** Envelope level below which a mode is dropped: -80 dB. */
const SILENCE = 1e-4;
const LN_1000 = Math.log(1000);

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function createRandom(seed: number): () => number {
  let state = (seed * 0x9e3779b1 + 0x3c6ef372) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Renders one strike to mono PCM. Pure and deterministic, so it runs in a Worker and in tests.
 *
 * A bank of decaying sinusoids alone sounds like a bell. What makes a cymbal crash is the plate
 * vibrating as far as it is thick, which pushes energy from the low modes up into a dense noisy
 * wash over some tens of milliseconds. That cascade is imitated, not simulated:
 * - high modes swell in late, later the higher they are, and louder the harder the hit
 * - a band of shaped noise blooms in on top and decays with them
 * - a hard hit shortens the stick contact, which brightens what is excited directly
 */
export function renderStrike(model: AcousticModel, strike: Strike, sampleRate: number): Float32Array {
  const velocity = clamp(strike.velocity, 0.05, 1);
  const zoneIndex = STRIKE_ZONES.indexOf(strike.zone);
  const length = Math.max(1, Math.floor(model.duration * sampleRate));
  const out = new Float32Array(length);
  const random = createRandom(model.seed * 7 + zoneIndex);

  const cascade = clamp(velocity ** 1.5 * ZONE_CASCADE[strike.zone] * model.washiness, 0, 1.5);
  // Shorter contact on a harder hit: the stick itself low-passes what it excites
  const contactCutoff = 1800 + 9000 * velocity;
  const nyquistGuard = sampleRate * 0.45;

  for (let i = 0; i < model.modeCount; i++) {
    const o = i * MODE_STRIDE;
    const f = model.modes[o]!;
    if (f >= nyquistGuard) continue;
    const t60 = model.modes[o + 1]!;
    const direct = 1 / Math.sqrt(1 + (f / contactCutoff) ** 2);
    const high = f > CASCADE_FLOOR;
    const octavesUp = high ? clamp(Math.log2(f / CASCADE_FLOOR) / 3, 0, 1) : 0;
    const amplitude =
      model.modes[o + 2 + zoneIndex]! * (direct * (high ? 0.35 : 1) + (high ? 1.1 * cascade : 0));
    if (amplitude <= 0) continue;

    // Attack: instant for what the stick excites, delayed for what the cascade feeds
    const rise = high ? 0.004 + 0.05 * cascade * octavesUp : 0.0005;
    const decayStep = Math.exp(-LN_1000 / (t60 * sampleRate));
    const riseStep = Math.exp(-1 / (rise * sampleRate));
    const samples = Math.min(length, Math.ceil((Math.log(1 / SILENCE) * t60 * sampleRate) / LN_1000));

    // Recursive sine: s[n] = 2cos(w)·s[n-1] − s[n-2]
    const w = (2 * Math.PI * f) / sampleRate;
    const k = 2 * Math.cos(w);
    const phase = high ? random() * Math.PI * 2 : 0;
    let s1 = Math.sin(phase - w);
    let s2 = Math.sin(phase - 2 * w);
    let decay = 1;
    let attack = 1;
    for (let n = 0; n < samples; n++) {
      const s = k * s1 - s2;
      s2 = s1;
      s1 = s;
      out[n] = out[n]! + amplitude * s * (decay - attack);
      decay *= decayStep;
      attack *= riseStep;
    }
  }

  // Level reference of the modal part, so noise and click sit in proportion to it
  let modalPeak = 0;
  for (let n = 0; n < length; n++) modalPeak = Math.max(modalPeak, Math.abs(out[n]!));
  if (modalPeak === 0) modalPeak = 1;

  // --- Wash: band-passed noise that blooms after the hit and shimmers as it fades
  const washLevel = 0.55 * cascade * modalPeak;
  if (washLevel > 0) {
    const washT60 = clamp(model.sustain * 0.3, 0.3, 2.5);
    const decayStep = Math.exp(-LN_1000 / (washT60 * sampleRate));
    const riseStep = Math.exp(-1 / ((0.03 + 0.05 * cascade) * sampleRate));
    const lowpass = 1 - Math.exp((-2 * Math.PI * (7000 + 5000 * model.brightness)) / sampleRate);
    const highpass = 1 - Math.exp((-2 * Math.PI * 2500) / sampleRate);
    const shimmerRate = 1 - Math.exp((-2 * Math.PI * 9) / sampleRate);
    let lp = 0;
    let hpState = 0;
    let shimmer = 0;
    let decay = 1;
    let attack = 1;
    const samples = Math.min(
      length,
      Math.ceil((Math.log(1 / SILENCE) * washT60 * sampleRate) / LN_1000)
    );
    for (let n = 0; n < samples; n++) {
      const white = random() * 2 - 1;
      lp += lowpass * (white - lp);
      hpState += highpass * (lp - hpState);
      shimmer += shimmerRate * (random() * 2 - 1 - shimmer);
      out[n] = out[n]! + washLevel * 3 * (lp - hpState) * (1 + 12 * shimmer) * (decay - attack);
      decay *= decayStep;
      attack *= riseStep;
    }
  }

  // --- Stick contact: a few milliseconds of bright noise
  const clickLevel = 0.3 * velocity * ZONE_CLICK[strike.zone] * modalPeak;
  const clickSamples = Math.min(length, Math.floor(0.004 * sampleRate));
  let previous = 0;
  for (let n = 0; n < clickSamples; n++) {
    const white = random() * 2 - 1;
    const envelope = (1 - n / clickSamples) ** 2 * Math.min(1, n / 4);
    out[n] = out[n]! + clickLevel * (white - previous) * envelope;
    previous = white;
  }

  // --- Normalise to the strength of the hit and fade the tail
  let peak = 0;
  for (let n = 0; n < length; n++) peak = Math.max(peak, Math.abs(out[n]!));
  const gain = peak > 0 ? (0.85 * (0.3 + 0.7 * velocity)) / peak : 0;
  const fade = Math.min(length, Math.floor(0.05 * sampleRate));
  for (let n = 0; n < length; n++) {
    const tail = length - 1 - n;
    out[n] = out[n]! * gain * (tail < fade ? tail / fade : 1);
  }
  return out;
}
