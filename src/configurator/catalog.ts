import type { BellShape, CymbalSpec, CymbalType, WeightClass } from './CymbalSpec';

export const INCH = 0.0254;

/** Standard mounting hole, 1/2" in diameter. */
export const HOLE_RADIUS = 0.00635;

/** Approximate density of tin bronze in kg/m³. No per-alloy figure was sourced. */
export const BRONZE_DENSITY = 8700;

export const CYMBAL_TYPE_IDS = ['splash', 'hihat', 'crash', 'ride', 'china'] as const;
export const WEIGHT_CLASS_IDS = [
  'extraLight',
  'light',
  'mediumLight',
  'medium',
  'mediumHeavy',
  'heavy',
  'extraHeavy',
] as const;
export const BELL_SHAPE_IDS = ['round', 'flat', 'cone', 'none'] as const;

/**
 * Mass in grams of a 20" cymbal at the middle of each weight class
 * (class limits 1570 / 1735 / 1900 / 2066 / 2314 / 2562 / 2892 g). Other diameters scale with radius².
 */
export const WEIGHT_CLASSES: Record<WeightClass, { label: string; grams20: number }> = {
  extraLight: { label: 'Extra light', grams20: 1652 },
  light: { label: 'Light', grams20: 1818 },
  mediumLight: { label: 'Medium light', grams20: 1983 },
  medium: { label: 'Medium', grams20: 2190 },
  mediumHeavy: { label: 'Medium heavy', grams20: 2438 },
  heavy: { label: 'Heavy', grams20: 2727 },
  extraHeavy: { label: 'Extra heavy', grams20: 3100 },
};

export interface CymbalTypeInfo {
  label: string;
  /** Allowed diameters in whole inches */
  minDiameter: number;
  maxDiameter: number;
  /** Outer band turned upwards, as a fraction of the radius (china only) */
  flange: number;
  defaults: Omit<CymbalSpec, 'type'>;
}

export const CYMBAL_TYPES: Record<CymbalType, CymbalTypeInfo> = {
  splash: {
    label: 'Splash',
    minDiameter: 6,
    maxDiameter: 12,
    flange: 0,
    defaults: {
      diameter: 10,
      weight: 'light',
      bellShape: 'round',
      bellSize: 0.45,
      bellHeight: 0.4,
      profile: 0.4,
      taper: 0.6,
    },
  },
  hihat: {
    label: 'Hi-hat',
    minDiameter: 13,
    maxDiameter: 15,
    flange: 0,
    defaults: {
      diameter: 14,
      weight: 'medium',
      bellShape: 'round',
      bellSize: 0.5,
      bellHeight: 0.45,
      profile: 0.45,
      taper: 0.15,
    },
  },
  crash: {
    label: 'Crash',
    minDiameter: 14,
    maxDiameter: 20,
    flange: 0,
    defaults: {
      diameter: 18,
      weight: 'mediumLight',
      bellShape: 'round',
      bellSize: 0.5,
      bellHeight: 0.5,
      profile: 0.5,
      taper: 0.7,
    },
  },
  ride: {
    label: 'Ride',
    minDiameter: 18,
    maxDiameter: 24,
    flange: 0,
    defaults: {
      diameter: 20,
      weight: 'medium',
      bellShape: 'round',
      bellSize: 0.6,
      bellHeight: 0.55,
      profile: 0.5,
      taper: 0.4,
    },
  },
  china: {
    label: 'China',
    minDiameter: 12,
    maxDiameter: 22,
    flange: 0.16,
    defaults: {
      diameter: 18,
      weight: 'mediumLight',
      bellShape: 'cone',
      bellSize: 0.45,
      bellHeight: 0.7,
      profile: 0.35,
      taper: 0.15,
    },
  },
};

export const BELL_SHAPES: Record<BellShape, string> = {
  round: 'Round',
  flat: 'Flat top',
  cone: 'Square (china)',
  none: 'None (flat ride)',
};

/** Physical ranges the normalised 0..1 spec sliders map onto. */
export const SHAPE_RANGES = {
  /** Bell diameter / cymbal diameter. Measured jazz rides: 10–14 cm on 20–22". */
  bellDiameterRatio: [0.16, 0.3],
  /** Bell height / bell radius. Measured: 1.1–1.7 cm on a 12.5–13.5 cm bell. */
  bellHeightRatio: [0.12, 0.34],
  /** Bow height / cymbal radius. Measured rides: 2.2–5.1 cm. */
  bowHeightRatio: [0.06, 0.2],
  /** Edge thickness / centre thickness, from no taper to a strongly tapered crash. */
  edgeThicknessRatio: [1, 0.45],
} as const satisfies Record<string, readonly [number, number]>;
