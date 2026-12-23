import {
  ALLOY_IDS,
  BELL_SHAPE_IDS,
  CYMBAL_TYPE_IDS,
  CYMBAL_TYPES,
  FINISH_IDS,
  HAMMER_PATTERN_IDS,
  LATHE_COVERAGE_IDS,
  LATHE_STYLE_IDS,
  SURFACE_DEFAULTS,
  WEIGHT_CLASS_IDS,
  WEIGHT_CLASSES,
} from './catalog';

export type CymbalType = (typeof CYMBAL_TYPE_IDS)[number];
export type WeightClass = (typeof WEIGHT_CLASS_IDS)[number];
export type BellShape = (typeof BELL_SHAPE_IDS)[number];
export type Alloy = (typeof ALLOY_IDS)[number];
export type HammerPattern = (typeof HAMMER_PATTERN_IDS)[number];
export type LatheStyle = (typeof LATHE_STYLE_IDS)[number];
export type LatheCoverage = (typeof LATHE_COVERAGE_IDS)[number];
export type Finish = (typeof FINISH_IDS)[number];

/**
 * Everything the user chooses about a cymbal. Shape sliders are normalised 0..1 and mapped onto
 * physical ranges in `profile.ts`, so every combination is a cymbal that could be made.
 */
export interface CymbalSpec {
  type: CymbalType;
  /** Diameter in whole inches, within the range of the type */
  diameter: number;
  weight: WeightClass;
  /** Specimen mass override, in whole grams. Zero uses the weight class. */
  grams: number;
  bellShape: BellShape;
  /** Bell diameter, small to large */
  bellSize: number;
  /** Bell height, shallow to tall */
  bellHeight: number;
  /** Bow height, low to high profile */
  profile: number;
  /** Thickness loss from bell to edge, none to strong */
  taper: number;

  alloy: Alloy;
  hammerPattern: HammerPattern;
  /** Sparse to overlapping clusters */
  hammerDensity: number;
  /** Small peen to large hammer face */
  hammerSize: number;
  /** Shallow to deep marks */
  hammerDepth: number;
  /** Whether the bell is hammered too */
  hammerBell: boolean;
  /** Each seed is a different set of blows with the same character */
  hammerSeed: number;
  latheTop: LatheStyle;
  latheBottom: LatheStyle;
  /** Which part of the top is lathed; the bottom is always lathed in full */
  latheCoverage: LatheCoverage;
  /** Leaves the bell unlathed on the top */
  latheRawBell: boolean;
  finish: Finish;
}

export function createSpec(type: CymbalType = 'crash'): CymbalSpec {
  return { type, grams: 0, ...CYMBAL_TYPES[type].defaults, ...SURFACE_DEFAULTS };
}

export const MAX_SEED = 9999;

export function massLimits(diameter: number) {
  const area = (diameter / 20) ** 2;
  return { min: Math.ceil(900 * area), max: Math.floor(3800 * area) };
}

const clamp01 = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

const oneOf = <T extends string>(ids: readonly T[], value: unknown, fallback: T): T =>
  ids.includes(value as T) ? (value as T) : fallback;

/** Returns a valid spec from untrusted input: unknown values fall back to the defaults of the type. */
export function normalizeSpec(input: Partial<Record<keyof CymbalSpec, unknown>>): CymbalSpec {
  const type = oneOf(CYMBAL_TYPE_IDS, input.type, 'crash');
  const info = CYMBAL_TYPES[type];
  const d = info.defaults;
  const s = SURFACE_DEFAULTS;
  const diameter =
    typeof input.diameter === 'number' && Number.isFinite(input.diameter)
      ? Math.min(info.maxDiameter, Math.max(info.minDiameter, Math.round(input.diameter)))
      : d.diameter;
  const { min, max } = massLimits(diameter);
  const requested = typeof input.grams === 'number' ? Math.round(input.grams) : 0;
  const grams = requested >= min && requested <= max ? requested : 0;
  const distance = (key: WeightClass) =>
    Math.abs(WEIGHT_CLASSES[key].grams20 * (diameter / 20) ** 2 - grams);
  return {
    type,
    diameter,
    grams,
    weight: grams
      ? WEIGHT_CLASS_IDS.reduce((best, key) => (distance(key) < distance(best) ? key : best))
      : oneOf(WEIGHT_CLASS_IDS, input.weight, d.weight),
    bellShape: oneOf(BELL_SHAPE_IDS, input.bellShape, d.bellShape),
    bellSize: clamp01(input.bellSize, d.bellSize),
    bellHeight: clamp01(input.bellHeight, d.bellHeight),
    profile: clamp01(input.profile, d.profile),
    taper: clamp01(input.taper, d.taper),
    alloy: oneOf(ALLOY_IDS, input.alloy, s.alloy),
    hammerPattern: oneOf(HAMMER_PATTERN_IDS, input.hammerPattern, s.hammerPattern),
    hammerDensity: clamp01(input.hammerDensity, s.hammerDensity),
    hammerSize: clamp01(input.hammerSize, s.hammerSize),
    hammerDepth: clamp01(input.hammerDepth, s.hammerDepth),
    hammerBell: typeof input.hammerBell === 'boolean' ? input.hammerBell : s.hammerBell,
    hammerSeed:
      typeof input.hammerSeed === 'number' && Number.isFinite(input.hammerSeed)
        ? Math.min(MAX_SEED, Math.max(0, Math.round(input.hammerSeed)))
        : s.hammerSeed,
    latheTop: oneOf(LATHE_STYLE_IDS, input.latheTop, s.latheTop),
    latheBottom: oneOf(LATHE_STYLE_IDS, input.latheBottom, s.latheBottom),
    latheCoverage: oneOf(LATHE_COVERAGE_IDS, input.latheCoverage, s.latheCoverage),
    latheRawBell: typeof input.latheRawBell === 'boolean' ? input.latheRawBell : s.latheRawBell,
    finish: oneOf(FINISH_IDS, input.finish, s.finish),
  };
}

export function specsEqual(a: CymbalSpec, b: CymbalSpec): boolean {
  for (const key of Object.keys(a) as Array<keyof CymbalSpec>) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** Shape controls reset on type change. Alloy is retained, but also affects thickness. */
export const SHAPE_FIELDS = [
  'type',
  'diameter',
  'grams',
  'weight',
  'bellShape',
  'bellSize',
  'bellHeight',
  'profile',
  'taper',
] as const satisfies ReadonlyArray<keyof CymbalSpec>;

/** Fields that decide where the hammer blows land, together with the shape. */
export const HAMMER_FIELDS = [
  'hammerPattern',
  'hammerDensity',
  'hammerSize',
  'hammerBell',
  'hammerSeed',
] as const satisfies ReadonlyArray<keyof CymbalSpec>;

export function fieldsDiffer(
  a: CymbalSpec,
  b: CymbalSpec,
  fields: ReadonlyArray<keyof CymbalSpec>
): boolean {
  return fields.some((key) => a[key] !== b[key]);
}
