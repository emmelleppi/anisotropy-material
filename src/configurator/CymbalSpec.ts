import { BELL_SHAPE_IDS, CYMBAL_TYPE_IDS, CYMBAL_TYPES, WEIGHT_CLASS_IDS } from './catalog';

export type CymbalType = (typeof CYMBAL_TYPE_IDS)[number];
export type WeightClass = (typeof WEIGHT_CLASS_IDS)[number];
export type BellShape = (typeof BELL_SHAPE_IDS)[number];

/**
 * Everything the user chooses about a cymbal. Shape sliders are normalised 0..1 and mapped onto
 * physical ranges in `profile.ts`, so every combination is a cymbal that could be made.
 */
export interface CymbalSpec {
  type: CymbalType;
  /** Diameter in whole inches, within the range of the type */
  diameter: number;
  weight: WeightClass;
  bellShape: BellShape;
  /** Bell diameter, small to large */
  bellSize: number;
  /** Bell height, shallow to tall */
  bellHeight: number;
  /** Bow height, low to high profile */
  profile: number;
  /** Thickness loss from bell to edge, none to strong */
  taper: number;
}

export function createSpec(type: CymbalType = 'crash'): CymbalSpec {
  return { type, ...CYMBAL_TYPES[type].defaults };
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
  const diameter =
    typeof input.diameter === 'number' && Number.isFinite(input.diameter)
      ? Math.min(info.maxDiameter, Math.max(info.minDiameter, Math.round(input.diameter)))
      : d.diameter;
  return {
    type,
    diameter,
    weight: oneOf(WEIGHT_CLASS_IDS, input.weight, d.weight),
    bellShape: oneOf(BELL_SHAPE_IDS, input.bellShape, d.bellShape),
    bellSize: clamp01(input.bellSize, d.bellSize),
    bellHeight: clamp01(input.bellHeight, d.bellHeight),
    profile: clamp01(input.profile, d.profile),
    taper: clamp01(input.taper, d.taper),
  };
}

export function specsEqual(a: CymbalSpec, b: CymbalSpec): boolean {
  return (
    a.type === b.type &&
    a.diameter === b.diameter &&
    a.weight === b.weight &&
    a.bellShape === b.bellShape &&
    a.bellSize === b.bellSize &&
    a.bellHeight === b.bellHeight &&
    a.profile === b.profile &&
    a.taper === b.taper
  );
}
