import type {
  Alloy,
  BellShape,
  CymbalSpec,
  CymbalType,
  Finish,
  HammerPattern,
  LatheCoverage,
  LatheStyle,
  WeightClass,
} from './CymbalSpec';

export const INCH = 0.0254;

/** Standard mounting hole, 1/2" in diameter. */
export const HOLE_RADIUS = 0.00635;

/** Nominal bulk estimates (kg/m³, GPa, Poisson ratio) and relative decay time.
 * The temper and internal losses of each instrument are unknown. */
export const METALS: Record<Alloy, { density: number; young: number; poisson: number; decay: number }> =
  {
    b20: { density: 8700, young: 110, poisson: 0.34, decay: 1 },
    b15: { density: 8750, young: 111, poisson: 0.34, decay: 0.98 },
    b12: { density: 8780, young: 112, poisson: 0.34, decay: 0.96 },
    b10: { density: 8800, young: 113, poisson: 0.34, decay: 0.95 },
    b8: { density: 8820, young: 115, poisson: 0.34, decay: 0.9 },
    brass: { density: 8530, young: 103, poisson: 0.35, decay: 0.72 },
    nickelSilver: { density: 8700, young: 125, poisson: 0.33, decay: 0.87 },
  };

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
export const ALLOY_IDS = ['b20', 'b15', 'b12', 'b10', 'b8', 'brass', 'nickelSilver'] as const;
export const HAMMER_PATTERN_IDS = ['none', 'hand', 'rings', 'spokes'] as const;
export const LATHE_STYLE_IDS = ['none', 'fine', 'traditional', 'wide', 'skim'] as const;
export const LATHE_COVERAGE_IDS = ['full', 'edge', 'bands'] as const;
export const FINISH_IDS = ['traditional', 'brilliant', 'sandblasted', 'patina'] as const;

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

type ShapeDefaults = Pick<
  CymbalSpec,
  'diameter' | 'weight' | 'bellShape' | 'bellSize' | 'bellHeight' | 'profile' | 'taper'
>;

/** How the metal is worked. Shared by every type, and kept when the type changes. */
export const SURFACE_DEFAULTS: Omit<CymbalSpec, 'type' | 'grams' | keyof ShapeDefaults> = {
  alloy: 'b20',
  hammerPattern: 'hand',
  hammerDensity: 0.5,
  hammerSize: 0.4,
  hammerDepth: 0.4,
  hammerBell: false,
  hammerSeed: 1,
  latheTop: 'traditional',
  latheBottom: 'traditional',
  latheCoverage: 'full',
  latheRawBell: false,
  finish: 'traditional',
};

export interface CymbalTypeInfo {
  label: string;
  /** Allowed diameters in whole inches */
  minDiameter: number;
  maxDiameter: number;
  /** Outer band turned upwards, as a fraction of the radius (china only) */
  flange: number;
  defaults: ShapeDefaults;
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
    maxDiameter: 22,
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

/** Keep legacy hi-hat links playable until the paired instrument is ready. */
const { hihat: _hihat, ...selectableTypes } = CYMBAL_TYPES;
export const SELECTABLE_TYPES = selectableTypes;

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

/**
 * Specular colour (F0, linear sRGB) of the clean metal. More tin makes bronze paler and less red.
 * Copper-based values are estimates to tune against photographs: no measured data was sourced.
 */
export const ALLOYS: Record<Alloy, { label: string; f0: readonly [number, number, number] }> = {
  b20: { label: 'B20 bell bronze (80/20)', f0: [0.92, 0.74, 0.46] },
  b15: { label: 'B15 (85/15)', f0: [0.93, 0.72, 0.43] },
  b12: { label: 'B12 (88/12)', f0: [0.94, 0.7, 0.41] },
  b10: { label: 'B10 (90/10)', f0: [0.945, 0.67, 0.39] },
  b8: { label: 'B8 (92/8)', f0: [0.95, 0.63, 0.36] },
  brass: { label: 'Brass', f0: [0.91, 0.78, 0.36] },
  nickelSilver: { label: 'Nickel silver', f0: [0.72, 0.69, 0.62] },
};

export const HAMMER_PATTERNS: Record<HammerPattern, string> = {
  none: 'None (pressed)',
  hand: 'Hand, irregular',
  rings: 'Machine, concentric rings',
  spokes: 'Machine, radial spokes',
};

/**
 * Lathing styles as two superimposed groove trains: the tonal grooves and a broader wave.
 * `pitch` in metres, `slope` as the peak surface slope of the groove wall, `skip` as the hammer-mark
 * depth in metres below which the tool rides over a dimple and leaves it raw.
 * Pitches are working estimates: no measured groove geometry was sourced.
 */
export const LATHE_STYLES: Record<
  LatheStyle,
  { label: string; pitch: number; slope: number; wavePitch: number; waveSlope: number; skip: number }
> = {
  none: { label: 'Unlathed (raw)', pitch: 0.001, slope: 0, wavePitch: 0.005, waveSlope: 0, skip: 0 },
  fine: {
    label: 'Fine (pinpoint)',
    pitch: 0.00035,
    slope: 0.1,
    wavePitch: 0.004,
    waveSlope: 0.01,
    skip: 0.0005,
  },
  traditional: {
    label: 'Traditional',
    pitch: 0.0008,
    slope: 0.2,
    wavePitch: 0.005,
    waveSlope: 0.03,
    skip: 0.0004,
  },
  wide: {
    label: 'Wide blade',
    pitch: 0.0013,
    slope: 0.26,
    wavePitch: 0.007,
    waveSlope: 0.1,
    skip: 0.0004,
  },
  skim: {
    label: 'Skim (light pass)',
    pitch: 0.0008,
    slope: 0.14,
    wavePitch: 0.005,
    waveSlope: 0.02,
    skip: 0.0002,
  },
};

export const LATHE_COVERAGES: Record<LatheCoverage, string> = {
  full: 'Full',
  edge: 'Edge band, raw centre',
  bands: 'Alternating bands',
};

export const FINISHES: Record<Finish, string> = {
  traditional: 'Traditional',
  brilliant: 'Brilliant',
  sandblasted: 'Sandblasted',
  patina: 'Patina',
};

/** Physical ranges of the normalised hammering sliders. Estimates: no measured mark geometry was sourced. */
export const HAMMER_RANGES = {
  /** Radius of a hammer mark in metres */
  radius: [0.003, 0.012],
  /** Depth of the deepest marks in metres */
  depth: [0.00005, 0.0004],
  /** Area of all marks over the hammered area; above 1 the marks overlap into clusters */
  coverage: [0.15, 1.3],
} as const satisfies Record<string, readonly [number, number]>;

/** Upper bound on generated hammer blows, within the 1500–7000 reported for real cymbals. */
export const MAX_HAMMER_BLOWS = 7000;
