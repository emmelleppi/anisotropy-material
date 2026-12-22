import type { Alloy, CymbalSpec, CymbalType, Finish, HammerPattern, LatheStyle } from './CymbalSpec';
import { WEIGHT_CLASS_IDS } from './catalog';
import type { CymbalShape } from './profile';

/** Where the stick lands. */
export const STRIKE_ZONES = ['bell', 'bow', 'edge'] as const;
export type StrikeZone = (typeof STRIKE_ZONES)[number];

/** Floats per mode: frequency (Hz), T60 (s), then the excitation gain of each strike zone. */
export const MODE_STRIDE = 2 + STRIKE_ZONES.length;

/**
 * Everything the synthesiser needs to render a strike, derived from how the cymbal is built.
 * A plausible preview that follows the spec, not a physical simulation.
 */
export interface AcousticModel {
  modeCount: number;
  modes: Float32Array;
  /** Tendency to break into a noisy wash when hit hard: thin edges and trashy types cascade more */
  washiness: number;
  /** -1 dark .. +1 bright */
  brightness: number;
  /** T60 of the low modes in seconds */
  sustain: number;
  /** Frequency of the lowest plate mode, the perceived "pitch" of the cymbal */
  pitch: number;
  /** Length worth rendering, in seconds */
  duration: number;
  /** Seeds the noise so a given cymbal always sounds the same */
  seed: number;
}

/**
 * Rossing's fit for the (m, 0) modes of cymbals is f = c·m^k, with k ≈ 1.73 falling to ≈ 1.60 above
 * m ≈ 5. `c` follows the plate law thickness / radius²: this constant reproduces his 10 Hz for an 18"
 * thin, 14–16 Hz for a 16" medium and 7.7 Hz for a 24" thin.
 */
const PLATE_CONSTANT = 615;
const LOW_EXPONENT = 1.73;
const HIGH_EXPONENT = 1.6;
const EXPONENT_KNEE = 5;
/** Chladni's law f ∝ (m + b·n)^p counts a nodal circle as `b` nodal diameters. */
const CIRCLE_WEIGHT = 2;
const MAX_FREQUENCY = 14000;

/** A real cymbal has thousands of modes: keep at most this many per log-spaced band. */
const BANDS = 24;
const MODES_PER_BAND = 18;
const BAND_FLOOR = 40;

/** Inharmonic partials of the bell, relative to its lowest. */
const BELL_PARTIALS = [1, 1.5, 2.09, 2.76, 3.5, 4.3, 5.2];
const BELL_CONSTANT = 1850;

const ALLOY_BRIGHTNESS: Record<Alloy, number> = {
  // Less tin: brighter and more focused. More tin: richer, wider.
  b20: 0,
  b15: 0.1,
  b12: 0.2,
  b10: 0.25,
  b8: 0.35,
  brass: -0.3,
  nickelSilver: 0.1,
};
const LATHE_BRIGHTNESS: Record<LatheStyle, number> = {
  // Deep sharp grooves add sparkle; unlathed is dark and dry
  none: -0.45,
  skim: 0,
  fine: 0.15,
  traditional: 0.2,
  wide: 0.3,
};
const FINISH_SUSTAIN: Record<Finish, number> = {
  traditional: 1,
  brilliant: 1,
  sandblasted: 0.75,
  patina: 0.9,
};
const FINISH_BRIGHTNESS: Record<Finish, number> = {
  traditional: 0,
  brilliant: 0,
  sandblasted: -0.25,
  patina: -0.15,
};
const TYPE_SUSTAIN: Record<CymbalType, number> = {
  splash: 0.8,
  hihat: 0.6,
  crash: 1,
  ride: 1,
  china: 0.55,
};
const TYPE_WASH: Record<CymbalType, number> = {
  splash: 1.1,
  hihat: 0.8,
  crash: 1,
  ride: 0.6,
  china: 1.4,
};
const TYPE_BRIGHTNESS: Record<CymbalType, number> = {
  splash: 0.15,
  hihat: 0.25,
  crash: 0,
  ride: 0,
  china: 0.2,
};
/**
 * A plate much smaller than the wavelength it radiates is a poor loudspeaker: air slips round the
 * edge. Below this frequency the modes are there but barely heard.
 */
const RADIATION_CORNER = 350;
/** How much each way of hammering breaks the symmetry of the plate. */
const PATTERN_IRREGULARITY: Record<HammerPattern, number> = {
  none: 0.1,
  rings: 0.35,
  spokes: 0.4,
  hand: 1,
};

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function createRandom(seed: number): () => number {
  let state = (seed * 0x9e3779b1 + 0x7f4a7c15) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Frequency of the plate mode with `q = m + 2n` equivalent nodal diameters. */
function plateFrequency(c: number, q: number): number {
  return q <= EXPONENT_KNEE
    ? c * q ** LOW_EXPONENT
    : c * EXPONENT_KNEE ** LOW_EXPONENT * (q / EXPONENT_KNEE) ** HIGH_EXPONENT;
}

/**
 * Relative motion of a mode at radius fraction `x`. Modes with many nodal diameters live at the
 * edge; nodal circles bring motion inwards.
 */
function modeShape(m: number, n: number, x: number): number {
  const rim = x ** (0.3 * Math.min(m, 12));
  if (n === 0) return rim + 0.05;
  return Math.abs(Math.sin((n + 0.25) * Math.PI * x)) * x ** (0.15 * Math.min(m, 12)) + 0.05;
}

export function deriveAcoustics(spec: CymbalSpec, shape: CymbalShape): AcousticModel {
  const random = createRandom(spec.hammerSeed + spec.diameter * 131);
  const meanThickness = (shape.centerThickness + shape.edgeThickness) / 2;
  const weightIndex = WEIGHT_CLASS_IDS.indexOf(spec.weight);

  // --- Character
  const hammered = spec.hammerPattern === 'none' ? 0 : 0.4 + 0.6 * spec.hammerDepth;
  const irregularity = clamp(
    PATTERN_IRREGULARITY[spec.hammerPattern] * hammered + (spec.type === 'china' ? 0.5 : 0),
    0,
    1.5
  );
  const brightness = clamp(
    ALLOY_BRIGHTNESS[spec.alloy] +
      LATHE_BRIGHTNESS[spec.latheTop] +
      FINISH_BRIGHTNESS[spec.finish] +
      TYPE_BRIGHTNESS[spec.type] -
      0.1 * (weightIndex - 3) -
      0.1 * hammered,
    -1,
    1
  );
  const coverageSustain = spec.latheCoverage === 'full' ? 1 : spec.latheCoverage === 'edge' ? 0.75 : 0.8;
  const sustain = clamp(
    5.5 *
      (shape.radius / 0.2286) *
      (meanThickness / 0.00095) ** 0.7 *
      TYPE_SUSTAIN[spec.type] *
      FINISH_SUSTAIN[spec.finish] *
      (spec.latheTop === 'none' ? 0.6 : coverageSustain) *
      (spec.latheBottom === 'none' ? 0.85 : 1) *
      (1 - 0.35 * hammered * (spec.hammerPattern === 'none' ? 0 : 1) * spec.hammerDepth),
    0.8,
    14
  );
  const washiness =
    clamp(0.0008 / shape.edgeThickness, 0.5, 1.6) * TYPE_WASH[spec.type] * (1 + 0.3 * irregularity);

  // Taller bows are stiffer shells: higher pitch
  const c = ((PLATE_CONSTANT * meanThickness) / shape.radius ** 2) * (0.8 + 0.4 * spec.profile);
  const t60 = (f: number): number => clamp(sustain * (f / 200) ** -0.42, 0.15, sustain * 1.3);
  const spectralFall = 0.6 - 0.3 * brightness;
  const tilt = (f: number): number =>
    ((Math.max(f, 200) / 200) ** -spectralFall * f * f) / (f * f + RADIATION_CORNER * RADIATION_CORNER);

  const zoneX: Record<StrikeZone, number> = {
    bell: clamp((shape.bellRadius * 0.5) / shape.radius, 0.06, 0.2),
    bow: 0.6,
    edge: 0.97,
  };
  /** How strongly a strike in each zone drives the plate as a whole */
  const zonePlate: Record<StrikeZone, number> = { bell: 0.35, bow: 0.8, edge: 1 };

  // --- Plate modes, bucketed into bands
  type Mode = { f: number; t60: number; gains: number[] };
  const bands: Mode[][] = Array.from({ length: BANDS }, () => []);
  const bandOf = (f: number): number =>
    clamp(
      Math.floor((Math.log(f / BAND_FLOOR) / Math.log(MAX_FREQUENCY / BAND_FLOOR)) * BANDS),
      0,
      BANDS - 1
    );
  const jitter = 0.004 + 0.03 * irregularity;

  for (let n = 0; ; n++) {
    const firstM = n === 0 ? 2 : 0;
    if (plateFrequency(c, firstM + CIRCLE_WEIGHT * n) > MAX_FREQUENCY) break;
    for (let m = firstM; ; m++) {
      const base = plateFrequency(c, m + CIRCLE_WEIGHT * n);
      if (base > MAX_FREQUENCY) break;
      // Hammering detunes every mode a little: the more irregular, the less bell-like the cymbal
      const f = base * (1 + (random() - 0.5) * 2 * jitter);
      const gains = STRIKE_ZONES.map((zone) => modeShape(m, n, zoneX[zone]) * zonePlate[zone] * tilt(f));
      bands[bandOf(f)]!.push({ f, t60: t60(f), gains });
      // Modes with nodal diameters come in pairs that asymmetry splits apart: the slow beating
      if (m > 0 && f < 2500) {
        const twin = f * (1 + 0.003 + 0.02 * irregularity * random());
        bands[bandOf(twin)]!.push({ f: twin, t60: t60(twin), gains: gains.map((g) => g * 0.8) });
      }
    }
  }

  const kept: Mode[] = [];
  for (const band of bands) {
    if (band.length <= MODES_PER_BAND) {
      kept.push(...band);
      continue;
    }
    // Random subset, louder to stand in for the modes left out (incoherent sum)
    for (let i = band.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [band[i], band[j]] = [band[j]!, band[i]!];
    }
    const boost = Math.sqrt(band.length / MODES_PER_BAND);
    for (let i = 0; i < MODES_PER_BAND; i++) {
      const mode = band[i]!;
      kept.push({ ...mode, gains: mode.gains.map((g) => g * boost) });
    }
  }

  // --- Bell: a small stiff shell with its own clear partials
  if (shape.bellRadius > 0) {
    const bellPitch = (BELL_CONSTANT * shape.centerThickness) / shape.bellRadius ** 2;
    const bellZone: Record<StrikeZone, number> = { bell: 3, bow: 0.36, edge: 0.06 };
    BELL_PARTIALS.forEach((ratio, i) => {
      const f = bellPitch * ratio;
      if (f > MAX_FREQUENCY) return;
      const level = 1 / (i + 1) ** 0.7;
      kept.push({
        f,
        t60: clamp(sustain * 0.8 * ratio ** -0.4, 0.3, sustain),
        gains: STRIKE_ZONES.map((zone) => bellZone[zone] * level),
      });
    });
  }

  kept.sort((a, b) => a.f - b.f);
  const modes = new Float32Array(kept.length * MODE_STRIDE);
  kept.forEach((mode, i) => {
    const o = i * MODE_STRIDE;
    modes[o] = mode.f;
    modes[o + 1] = mode.t60;
    for (let z = 0; z < STRIKE_ZONES.length; z++) modes[o + 2 + z] = mode.gains[z]!;
  });

  return {
    modeCount: kept.length,
    modes,
    washiness,
    brightness,
    sustain,
    pitch: plateFrequency(c, 2),
    duration: clamp(sustain * 0.85, 1.2, 7),
    seed: spec.hammerSeed,
  };
}
