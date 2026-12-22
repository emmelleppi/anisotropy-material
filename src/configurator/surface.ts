import type { CymbalSpec, Finish, LatheStyle } from './CymbalSpec';
import { ALLOYS, LATHE_COVERAGE_IDS, LATHE_STYLES } from './catalog';

/** Lathing of one face, ready for the shader. Lengths in metres, slopes as rise over run. */
export interface FaceSurface {
  lathed: boolean;
  pitch: number;
  slope: number;
  wavePitch: number;
  waveSlope: number;
  /** Hammer-mark depth beyond which the lathe tool leaves the bottom of a dimple raw */
  skipDepth: number;
  /** Index into `LATHE_COVERAGE_IDS`; the bottom is always 0 (full) */
  coverage: number;
}

/** Appearance of the worked metal, derived from the spec. */
export interface SurfaceParams {
  /** Specular colour of the bare lathed metal, linear sRGB */
  f0: [number, number, number];
  /** GGX alpha along the grooves: low, the tool leaves a smooth cut */
  alphaGroove: number;
  /** GGX alpha across the grooves, before the grooves themselves widen it */
  alphaRadial: number;
  /** GGX alpha of unlathed oxide scale */
  alphaRaw: number;
  /** Strength of uneven tarnish on the lathed metal, 0..1 */
  patina: number;
  top: FaceSurface;
  bottom: FaceSurface;
  rawBell: boolean;
}

/**
 * What each finish does to the metal left by the lathe:
 * - brilliant: buffing rounds the groove walls and polishes both axes towards a mirror
 * - sandblasted: blasting hides the directionality and leaves a semi-matt lustre
 * - patina: aged brown-gold, a little duller, unevenly tarnished
 */
const FINISH_LOOK: Record<
  Finish,
  {
    alphaGroove: number;
    alphaRadial: number;
    alphaRaw: number;
    grooveGain: number;
    tint: readonly [number, number, number];
    desaturate: number;
    patina: number;
  }
> = {
  traditional: {
    alphaGroove: 0.075,
    alphaRadial: 0.36,
    alphaRaw: 0.6,
    grooveGain: 1,
    tint: [1, 1, 1],
    desaturate: 0,
    patina: 0,
  },
  brilliant: {
    alphaGroove: 0.045,
    alphaRadial: 0.13,
    alphaRaw: 0.32,
    grooveGain: 0.45,
    tint: [1, 1, 1],
    desaturate: 0,
    patina: 0,
  },
  sandblasted: {
    alphaGroove: 0.42,
    alphaRadial: 0.48,
    alphaRaw: 0.7,
    grooveGain: 0.5,
    tint: [0.92, 0.92, 0.92],
    desaturate: 0.25,
    patina: 0,
  },
  patina: {
    alphaGroove: 0.15,
    alphaRadial: 0.42,
    alphaRaw: 0.65,
    grooveGain: 0.9,
    tint: [0.74, 0.62, 0.46],
    desaturate: 0,
    patina: 1,
  },
};

/** Fine lathing leaves the metal between grooves smoother; a wide blade tears it more. */
const STYLE_RADIAL_SCALE: Record<LatheStyle, number> = {
  none: 1,
  fine: 0.8,
  traditional: 1,
  wide: 1.15,
  skim: 1,
};

function face(style: LatheStyle, grooveGain: number, coverage: number): FaceSurface {
  const s = LATHE_STYLES[style];
  return {
    lathed: style !== 'none',
    pitch: s.pitch,
    slope: s.slope * grooveGain,
    wavePitch: s.wavePitch,
    waveSlope: s.waveSlope * grooveGain,
    skipDepth: s.skip,
    coverage,
  };
}

export function deriveSurface(spec: CymbalSpec): SurfaceParams {
  const look = FINISH_LOOK[spec.finish];
  const base = ALLOYS[spec.alloy].f0;
  const luma = base[0] * 0.2126 + base[1] * 0.7152 + base[2] * 0.0722;
  const f0 = base.map((c, i) => (c + (luma - c) * look.desaturate) * look.tint[i]!) as [
    number,
    number,
    number,
  ];

  return {
    f0,
    alphaGroove: look.alphaGroove,
    alphaRadial: look.alphaRadial * STYLE_RADIAL_SCALE[spec.latheTop],
    alphaRaw: look.alphaRaw,
    patina: look.patina,
    top: face(spec.latheTop, look.grooveGain, LATHE_COVERAGE_IDS.indexOf(spec.latheCoverage)),
    bottom: face(spec.latheBottom, look.grooveGain, 0),
    rawBell: spec.latheRawBell,
  };
}
