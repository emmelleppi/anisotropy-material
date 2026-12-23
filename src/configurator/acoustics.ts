import { acousticMatch } from './acousticMatch';
import { acousticSurface } from './acousticSurface';
import { buildFeatures } from './buildFeatures';
import type { Alloy, CymbalSpec, CymbalType, Finish, HammerPattern } from './CymbalSpec';
import { LATHE_STYLES, METALS, WEIGHT_CLASS_IDS } from './catalog';
import { generateHammerBlows } from './hammering';
import { hammerResponse } from './hammerResponse';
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
  build: ReturnType<typeof buildFeatures>;
  reference: ReturnType<typeof acousticMatch>;
  modeCount: number;
  modes: Float32Array;
  type: CymbalType;
  alloy: Alloy;
  hole: number;
  taper: number;
  bell: number;
  bandRates: Float32Array;
  marks: Float32Array;
  topSkip: number;
  bottomSkip: number;
  bellPitch: number;
  bellLoss: number;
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
const ORDERS = 32;
const BRANCHES = 8;
const GAUGES = [0.58, 1, 1.6, 2.6, 4.9];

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
  if (m < ORDERS && n < BRANCHES) {
    const row = shellModes[m * BRANCHES + n]!;
    const p = 32 * clamp((x - hole) / (1 - hole), 0, 1);
    const i = Math.min(31, Math.floor(p));
    const index = 47 + i + (taper > 0.7 ? 33 : 0);
    const t = taper > 0.7 ? (taper - 0.7) / 0.3 : taper / 0.7;
    const a = row[index]! + (row[index + 1]! - row[index]!) * (p - i);
    const b = row[index + 33]! + (row[index + 34]! - row[index + 33]!) * (p - i);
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

function bilinear(row: number[], offset: number, x: number, y: number): number {
  const i = Math.min(1, Math.floor(x)),
    j = Math.min(1, Math.floor(y));
  const k = offset + 3 * i + j;
  const a = row[k]! + (row[k + 1]! - row[k]!) * (y - j);
  const b = row[k + 3]! + (row[k + 4]! - row[k + 3]!) * (y - j);
  return a + (b - a) * (x - i);
}

/** Trilinear gauge × bow × taper, plus a coupled cup and flange grid. */
function shellLookup(spec: CymbalSpec, gauge: number) {
  let i = 0;
  while (i < GAUGES.length - 2 && GAUGES[i + 1]! < gauge) i++;
  const t = clamp((gauge - GAUGES[i]!) / (GAUGES[i + 1]! - GAUGES[i]!), 0, 1);
  const taper = spec.taper <= 0.7 ? spec.taper / 0.7 : 1 + (spec.taper - 0.7) / 0.3;
  const flange = spec.type === 'china' ? 1 : 0;
  const curve = spec.bellShape === 'cone' ? 2 : spec.bellShape === 'flat' ? 1 : 0;
  return (index: number) => {
    const row = shellModes[index]!;
    const cup = sensitivity[index]!;
    const ratio =
      spec.bellShape === 'none'
        ? cup[54 + flange]!
        : bilinear(cup, 27 * flange + 9 * curve, 2 * spec.bellSize, 2 * spec.bellHeight);
    const a = bilinear(row, 2 + 9 * i, 2 * spec.profile, taper);
    const b = bilinear(row, 11 + 9 * i, 2 * spec.profile, taper);
    return ratio * (a + (b - a) * t);
  };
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
  const rings = surface.compliance.length;
  const field = hammerResponse(blows, shape, rings, ORDERS);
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
  // Extra scattering and loss on densely indented surfaces, relative to
  // the default hand-hammered crash. These coefficients are estimates.
  const relief = clamp(field.slope / 0.014616 - 1, -1, 2);
  const trebleDb =
    0.45 * surface.topDb +
    0.68 * surface.bottomDb +
    10 * FINISH_BRIGHTNESS[spec.finish] +
    4 * ALLOY_BRIGHTNESS[spec.alloy] -
    1.8 * (hammered - 0.64) -
    1.25 * relief;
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
      Math.exp(-0.09 * relief) *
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
  const shellScale = speed * (0.2286 / shape.radius);
  const gauge =
    (0.2286 / shape.radius) ** 3 * (shape.mass / 1.60623) * (METALS.b20.density / metal.density);
  const lookup = shellLookup(spec, gauge);
  const splits = new Float32Array(shellModes.length);
  const phases = new Float32Array(shellModes.length);
  const work = new Float32Array(shellModes.length);
  const bandRates = new Float32Array(4);
  const counts = new Float32Array(4);
  function shellFrequency(index: number): number {
    const row = shellModes[index]!;
    const t = spec.taper;
    // Use radial modal participation to distinguish cuts near the rim from
    // the same area machined near the centre. This is a compliance proxy.
    let participation = 0;
    let flex = 0;
    let cold = 0,
      real = 0,
      imag = 0;
    for (let j = 0; j < surface.compliance.length; j++) {
      const x = (j + 0.5) / surface.compliance.length;
      if (x < hole) continue;
      const w = x * modeShape(row[0]!, row[1]!, x, hole, t) ** 2;
      participation += w;
      flex += w * surface.compliance[j]!;
      cold += w * field.mean[j]!;
      real += w * field.re[row[0]! * rings + j]!;
      imag += w * field.im[row[0]! * rings + j]!;
    }
    const norm = 1 / Math.max(1e-12, participation);
    work[index] = Math.min(1, cold * norm);
    splits[index] = Math.min(0.035, 0.42 * Math.hypot(real, imag) * norm);
    phases[index] = -0.5 * Math.atan2(imag, real);
    return shellScale * lookup(index) * Math.sqrt(participation / Math.max(1e-12, flex));
  }
  const frequencies = shellModes.map((row, index) => {
    const f = shellFrequency(index);
    const reference = row[15]!;
    const band = reference < 600 ? 0 : reference < 1800 ? 1 : reference < 4000 ? 2 : 3;
    bandRates[band]! += Math.log(f / reference);
    counts[band]!++;
    return f;
  });
  for (let j = 0; j < 4; j++) bandRates[j] = clamp(Math.exp(bandRates[j]! / counts[j]!), 0.48, 2.5);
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
    if (n >= BRANCHES && plateFrequency(c, CIRCLE_WEIGHT * n) > MAX_FREQUENCY) break;
    for (let m = 0; ; m++) {
      const shell = n < BRANCHES && m < ORDERS;
      const index = m * BRANCHES + n;
      const base = shell ? frequencies[index]! : plateFrequency(c, m + CIRCLE_WEIGHT * n);
      if (base > MAX_FREQUENCY) {
        if (shell) continue;
        break;
      }
      // Hammering detunes every mode a little: the more irregular, the less bell-like the cymbal
      // Key randomness to a mode, not the sorted frequency list. Changing
      // geometry can move a different mode across a band limit.
      const random = createRandom(seed * 65537 + n * 256 + m);
      // Cold work is a proxy for residual stress, not a measured stress map.
      const strain = shell ? work[index]! : 0;
      const split = shell ? splits[index]! : 0;
      const f = base * (1 + 0.065 * strain - split / 2 + (random() - 0.5) * 2 * jitter);
      const gains = STRIKE_ZONES.map(
        (zone) => Math.abs(modeShape(m, n, zoneX[zone], hole, spec.taper)) * zonePlate[zone] * tilt(f)
      );
      const phase = m === 0 ? 0 : shell && split > 0 ? phases[index]! : random() * Math.PI;
      bands[bandOf(f)]!.push({
        f,
        t60: t60(f) / (1 + 0.6 * strain),
        gains,
        m,
        n,
        phase,
        radiation: tilt(f),
      });
      // Modes with nodal diameters come in pairs that asymmetry splits apart: the slow beating
      if (m > 0 && f < 2500) {
        const twin = f * (1 + split + 0.003 + 0.012 * irregularity * random());
        bands[bandOf(twin)]!.push({
          f: twin,
          t60: t60(twin) / (1 + 0.6 * strain),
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
      mode.n < BRANCHES && mode.m < ORDERS
        ? mode.n + mode.m / ORDERS
        : BRANCHES + ((mode.m * 0.618034 + mode.n * 0.414214) % 1);
    band.sort((a, b) => priority(a) - priority(b));
    const boost = Math.sqrt(band.length / MODES_PER_BAND);
    for (let i = 0; i < MODES_PER_BAND; i++) {
      const mode = band[i]!;
      kept.push({ ...mode, gains: mode.gains.map((g) => g * boost), radiation: mode.radiation * boost });
    }
  }

  // --- Bell: a small stiff shell with its own clear partials
  let bellPitch = 0;
  let bellLoss = 0;
  if (shape.bellRadius > 0) {
    // Area-weighted indentation over the cup alone. Keep the unhammered
    // bell unchanged, including when a neighbouring annulus overlaps it.
    const span = (rings * shape.bellRadius) / shape.radius;
    if (spec.hammerBell) {
      for (let j = 0; j < span; j++) {
        bellLoss += (field.mean[j]! * (Math.min(span, j + 1) ** 2 - j * j)) / (span * span);
      }
      bellLoss = Math.min(0.65, 3 * bellLoss);
    }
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
            (1 - bellLoss),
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
    build: buildFeatures(spec, shape),
    reference: acousticMatch(spec),
    modes,
    type: spec.type,
    alloy: spec.alloy,
    hole,
    taper: spec.taper,
    bell: shape.bellRadius / shape.radius,
    bellPitch,
    bellLoss,
    contact: surface.contact,
    bottomContactDb: surface.bottomDb,
    bandRates,
    marks: field.marks,
    topSkip: LATHE_STYLES[spec.latheTop].skip,
    bottomSkip: LATHE_STYLES[spec.latheBottom].skip,
    trebleDb,
    washiness,
    brightness,
    sustain,
    pitch: frequencies[2 * BRANCHES]!,
    duration: clamp(sustain * 0.85, 1.2, 7),
    seed,
  };
}
