import { acousticSurface } from './acousticSurface';
import type { Alloy, CymbalSpec, CymbalType, Finish, HammerPattern } from './CymbalSpec';
import { METALS, WEIGHT_CLASS_IDS } from './catalog';
import { BLOW_STRIDE, generateHammerBlows, type HammerBlows } from './hammering';
import type { CymbalShape } from './profile';
import shellModes from './shellModes.json';
import sensitivity from './shellSensitivity.json';

/** Where the stick lands. */
export const STRIKE_ZONES = ['bell', 'bow', 'edge'] as const;
export type StrikeZone = (typeof STRIKE_ZONES)[number];

/** Frequency, T60, reference gains, azimuthal order (-1 for bell), radial order, phase, radiation. */
export const MODE_STRIDE = 9;

/**
 * Serializable reduced model. Low bending branches use an annular shallow-shell FEM;
 * the high-frequency population, mounting losses and asymmetry are estimates.
 */
export interface AcousticModel {
  modeCount: number;
  modes: Float32Array;
  type: CymbalType;
  alloy: Alloy;
  hole: number;
  taper: number;
  bell: number;
  rate: number;
  bellPitch: number;
  /** Local tool response and whole-disc high-frequency response, dB. */
  contact: Float32Array;
  bottomContactDb: number;
  trebleDb: number;
  /** Tendency to break into a noisy wash when hit hard: thin edges and trashy types cascade more */
  washiness: number;
  /** -1 dark .. +1 bright */
  brightness: number;
  /** T60 of the low modes in seconds */
  sustain: number;
  /** Unsplit (2,0) mode, Hz */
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
const FINISH_SUSTAIN: Record<Finish, number> = {
  traditional: 1,
  brilliant: 1.035,
  sandblasted: 0.75,
  patina: 0.9,
};
const FINISH_BRIGHTNESS: Record<Finish, number> = {
  traditional: 0,
  brilliant: 0.1,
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
  let state = (Math.imul(seed, 0x9e3779b1) + 0x7f4a7c15) >>> 0;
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
function modeShape(m: number, n: number, x: number, hole: number, taper: number): number {
  if (m <= 18 && n < 4) {
    const row = shellModes[m * 4 + n]!;
    const p = 16 * clamp((x - hole) / (1 - hole), 0, 1);
    const i = Math.min(15, Math.floor(p));
    const index = 5 + i + (taper > 0.7 ? 17 : 0);
    const t = taper > 0.7 ? (taper - 0.7) / 0.3 : taper / 0.7;
    const a = row[index]! + (row[index + 1]! - row[index]!) * (p - i);
    const b = row[index + 17]! + (row[index + 18]! - row[index + 17]!) * (p - i);
    return (a + (b - a) * t) / 1000;
  }
  const rim = x ** (0.3 * Math.min(m, 12));
  if (n === 0) return rim + 0.05;
  return Math.abs(Math.sin((n + 0.25) * Math.PI * x)) * x ** (0.15 * Math.min(m, 12)) + 0.05;
}

/** Sample a standing wave at the actual contact point. Split pairs have orthogonal axes. */
export function excitation(
  model: AcousticModel,
  o: number,
  x: number,
  angle: number,
  bellMix: number
): number {
  const a = model.modes;
  const m = a[o + 5]!;
  if (m < 0) {
    const contact = Math.min(1, x / model.bell);
    return a[o + 2]! * (0.02 + 0.98 * bellMix * Math.cos(a[o + 6]! * contact * Math.PI));
  }
  return (
    modeShape(m, a[o + 6]!, x, model.hole, model.taper) *
    Math.cos(m * angle + a[o + 7]!) *
    a[o + 8]! *
    (1 - 0.65 * bellMix)
  );
}

function bendingSpeed(metal: (typeof METALS)[Alloy]): number {
  return Math.sqrt(metal.young / (metal.density * (1 - metal.poisson ** 2)));
}

/** Ratios for one-at-a-time shell solves (bake_modes.py). Interpolate towards
 * either side of the reference. Combined departures are a separable estimate. */
function shellRatio(spec: CymbalSpec, index: number): number {
  const row = sensitivity[index]!;
  const scale = (offset: number, t: number) =>
    1 + Math.abs(2 * t - 1) * (row[offset + (t > 0.5 ? 1 : 0)]! - 1);
  const bell =
    spec.bellShape === 'none'
      ? row[8]!
      : scale(2, spec.bellSize) *
        scale(4, spec.bellHeight) *
        (spec.bellShape === 'flat' ? row[6]! : spec.bellShape === 'cone' ? row[7]! : 1);
  return scale(0, spec.profile) * bell * (spec.type === 'china' ? row[9]! : 1);
}

/** Principal axis of the second angular moment of the actual hammer marks. */
function hammerAxis(blows: HammerBlows): number {
  let xx = 0;
  let xy = 0;
  for (let i = 0; i < blows.data.length; i += BLOW_STRIDE) {
    const x = blows.data[i]!;
    const z = blows.data[i + 1]!;
    const w = blows.data[i + 2]! ** 2 * blows.data[i + 3]!;
    xx += w * (x * x - z * z);
    xy += w * 2 * x * z;
  }
  return 0.5 * Math.atan2(xy, xx);
}

export function deriveAcoustics(
  spec: CymbalSpec,
  shape: CymbalShape,
  blows = generateHammerBlows(spec, shape)
): AcousticModel {
  const seed = spec.hammerPattern === 'none' ? 1 : spec.hammerSeed;
  const surface = acousticSurface(spec, shape);
  const metal = METALS[spec.alloy];
  const speed = bendingSpeed(metal) / bendingSpeed(METALS.b20);
  const hole = shape.holeRadius / shape.radius;
  const axis = hammerAxis(blows);
  const meanThickness = (shape.centerThickness + shape.edgeThickness) / 2;
  const weightIndex = WEIGHT_CLASS_IDS.indexOf(spec.weight);

  // --- Character
  const hammered =
    spec.hammerPattern === 'none'
      ? 0
      : (0.4 + 0.6 * spec.hammerDepth) *
        (0.75 + 0.5 * spec.hammerDensity) *
        (0.9 + 0.25 * spec.hammerSize);
  const irregularity = clamp(
    PATTERN_IRREGULARITY[spec.hammerPattern] * hammered + (spec.type === 'china' ? 0.5 : 0),
    0,
    1.5
  );
  const trebleDb =
    0.45 * surface.topDb +
    0.68 * surface.bottomDb +
    10 * FINISH_BRIGHTNESS[spec.finish] +
    4 * ALLOY_BRIGHTNESS[spec.alloy] -
    1.8 * (hammered - 0.64);
  const brightness = clamp(
    ALLOY_BRIGHTNESS[spec.alloy] +
      0.2 +
      0.1 * surface.topDb +
      0.065 * surface.bottomDb +
      FINISH_BRIGHTNESS[spec.finish] +
      TYPE_BRIGHTNESS[spec.type] -
      0.1 * (weightIndex - 3) -
      0.1 * hammered,
    -1,
    1
  );
  const cutSustain =
    (1 - 0.32 * surface.rawFraction) * Math.exp(0.032 * surface.topDb + 0.036 * surface.bottomDb);
  const sustain = clamp(
    5.5 *
      metal.decay *
      (shape.radius / 0.2286) *
      (meanThickness / 0.00095) ** 0.7 *
      TYPE_SUSTAIN[spec.type] *
      FINISH_SUSTAIN[spec.finish] *
      cutSustain *
      (1 - 0.35 * hammered * (spec.hammerPattern === 'none' ? 0 : 1) * spec.hammerDepth),
    0.8,
    14
  );
  const washiness =
    clamp(0.0008 / shape.edgeThickness, 0.5, 1.6) * TYPE_WASH[spec.type] * (1 + 0.3 * irregularity);

  // Taller bows are stiffer shells: higher pitch
  const profileScale = 0.8 + 0.4 * spec.profile;
  const c =
    (((PLATE_CONSTANT * meanThickness) / shape.radius ** 2) * profileScale * speed) /
    Math.sqrt(surface.meanCompliance);
  // The FEM already accounts for the change in thickness at constant mass.
  // Scale only for material, mass per unit projected area and radius here.
  const shellScale =
    speed * (0.2286 / shape.radius) ** 4 * (shape.mass / 1.60623) * (METALS.b20.density / metal.density);
  function shellFrequency(index: number): number {
    const row = shellModes[index]!;
    const t = spec.taper;
    // Use radial modal participation to distinguish cuts near the rim from
    // the same area machined near the centre. This is a compliance proxy.
    let participation = 0;
    let flex = 0;
    for (let j = 0; j < surface.compliance.length; j++) {
      const x = (j + 0.5) / surface.compliance.length;
      if (x < hole) continue;
      const w = x * modeShape(row[0]!, row[1]!, x, hole, t) ** 2;
      participation += w;
      flex += w * surface.compliance[j]!;
    }
    return (
      shellScale *
      shellRatio(spec, index) *
      Math.sqrt(participation / Math.max(1e-12, flex)) *
      (t <= 0.7
        ? row[2]! + ((row[3]! - row[2]!) * t) / 0.7
        : row[3]! + ((row[4]! - row[3]!) * (t - 0.7)) / 0.3)
    );
  }
  const t60 = (f: number): number =>
    clamp(sustain * (f / 200) ** -0.42 * 2 ** ((0.09 * trebleDb * f) / (f + 1800)), 0.15, sustain * 1.3);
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
  type Mode = {
    f: number;
    t60: number;
    gains: number[];
    m: number;
    n: number;
    phase: number;
    radiation: number;
  };
  const bands: Mode[][] = Array.from({ length: BANDS }, () => []);
  const bandOf = (f: number): number =>
    clamp(
      Math.floor((Math.log(f / BAND_FLOOR) / Math.log(MAX_FREQUENCY / BAND_FLOOR)) * BANDS),
      0,
      BANDS - 1
    );
  const jitter = 0.004 + 0.03 * irregularity;

  for (let n = 0; ; n++) {
    if (n >= 4 && plateFrequency(c, CIRCLE_WEIGHT * n) > MAX_FREQUENCY) break;
    for (let m = 0; ; m++) {
      const shell = n < 4 && m <= 18;
      const base = shell ? shellFrequency(m * 4 + n) : plateFrequency(c, m + CIRCLE_WEIGHT * n);
      if (base > MAX_FREQUENCY) {
        if (shell) continue;
        break;
      }
      // Hammering detunes every mode a little: the more irregular, the less bell-like the cymbal
      // Key randomness to a mode, not the sorted frequency list. Changing
      // geometry can move a different mode across a band limit.
      const random = createRandom(seed * 65537 + n * 256 + m);
      const f = base * (1 + (random() - 0.5) * 2 * jitter);
      const gains = STRIKE_ZONES.map(
        (zone) => Math.abs(modeShape(m, n, zoneX[zone], hole, spec.taper)) * zonePlate[zone] * tilt(f)
      );
      const phase = m === 0 ? 0 : random() * Math.PI - m * axis;
      bands[bandOf(f)]!.push({ f, t60: t60(f), gains, m, n, phase, radiation: tilt(f) });
      // Modes with nodal diameters come in pairs that asymmetry splits apart: the slow beating
      if (m > 0 && f < 2500) {
        const twin = f * (1 + 0.003 + 0.02 * irregularity * random());
        bands[bandOf(twin)]!.push({
          f: twin,
          t60: t60(twin),
          gains: gains.map((g) => g * 0.8),
          m,
          n,
          phase: phase + Math.PI / 2,
          radiation: tilt(twin) * 0.8,
        });
      }
    }
  }

  const kept: Mode[] = [];
  for (const band of bands) {
    if (band.length <= MODES_PER_BAND) {
      kept.push(...band);
      continue;
    }
    // Preserve computed bending modes first, then sample the dense high
    // branches in stable order. Keep pairs adjacent in the priority ranking.
    const priority = (mode: Mode): number =>
      mode.n < 4 && mode.m <= 18
        ? mode.n + mode.m / 20
        : 4 + ((mode.m * 0.618034 + mode.n * 0.414214) % 1);
    band.sort((a, b) => priority(a) - priority(b));
    const boost = Math.sqrt(band.length / MODES_PER_BAND);
    for (let i = 0; i < MODES_PER_BAND; i++) {
      const mode = band[i]!;
      kept.push({ ...mode, gains: mode.gains.map((g) => g * boost), radiation: mode.radiation * boost });
    }
  }

  // --- Bell: a small stiff shell with its own clear partials
  let bellPitch = 0;
  if (shape.bellRadius > 0) {
    const curve = spec.bellShape === 'cone' ? 1.09 : spec.bellShape === 'flat' ? 0.91 : 1;
    bellPitch =
      ((BELL_CONSTANT * shape.centerThickness) / shape.bellRadius ** 2) *
      speed *
      curve *
      (1 + 0.32 * (spec.bellHeight - 0.55));
    const bellZone: Record<StrikeZone, number> = { bell: 3, bow: 0.36, edge: 0.06 };
    BELL_PARTIALS.forEach((ratio, i) => {
      const f = bellPitch * ratio;
      if (f > MAX_FREQUENCY) return;
      const level = 1 / (i + 1) ** 0.7;
      kept.push({
        f,
        t60: clamp(
          sustain *
            0.8 *
            ratio ** -0.4 *
            (spec.latheRawBell && spec.latheTop !== 'none' && spec.latheCoverage !== 'edge' ? 0.8 : 1) *
            (1 - (spec.hammerBell ? 0.2 * hammered : 0)),
          0.3,
          sustain
        ),
        gains: STRIKE_ZONES.map((zone) => bellZone[zone] * level),
        m: -1,
        n: i,
        phase: 0,
        radiation: level,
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
    modes[o + 5] = mode.m;
    modes[o + 6] = mode.n;
    modes[o + 7] = mode.phase;
    modes[o + 8] = mode.radiation;
  });

  return {
    modeCount: kept.length,
    modes,
    type: spec.type,
    alloy: spec.alloy,
    hole,
    taper: spec.taper,
    bell: shape.bellRadius / shape.radius,
    bellPitch,
    contact: surface.contact,
    bottomContactDb: surface.bottomDb,
    trebleDb,
    rate: clamp((c / 13.5) ** 0.23, 0.78, 1.42),
    washiness,
    brightness,
    sustain,
    pitch: shellFrequency(8),
    duration: clamp(sustain * 0.85, 1.2, 7),
    seed,
  };
}
