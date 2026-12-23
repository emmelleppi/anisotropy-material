import type { BellShape, CymbalSpec } from './CymbalSpec';
import { CYMBAL_TYPES, HOLE_RADIUS, INCH, METALS, SHAPE_RANGES, WEIGHT_CLASSES } from './catalog';

const lerp = (range: readonly [number, number], t: number): number =>
  range[0] + (range[1] - range[0]) * t;

/** Share of the fully blended bell curve, which meets the bow without a crease. */
const BELL_BLEND = 0.35;
/** Radius fraction where the flat top of a square bell ends. */
const CONE_TOP = 0.5;
/** How steeply a china flange turns back up, relative to the bow slope it mirrors. */
const FLANGE_LIFT = 1.8;
const MASS_STEPS = 512;
const EDGE_CAP_SEGMENTS = 8;

/** Physical cymbal derived from a spec, in metres and kilograms. The axis of revolution is +Y. */
export interface CymbalShape {
  radius: number;
  holeRadius: number;
  /** 0 for a flat ride */
  bellRadius: number;
  bellHeight: number;
  bowHeight: number;
  /** Radius where a china flange starts; equals `radius` without a flange */
  flangeStart: number;
  mass: number;
  centerThickness: number;
  edgeThickness: number;
  /** Height of the mid surface above the plane of the edge circle before any flange */
  height(r: number): number;
  thickness(r: number): number;
}

function bellCurve(shape: BellShape, s: number): number {
  if (s >= 1) return 0;
  if (shape === 'cone') return s <= CONE_TOP ? 1 : 1 - (s - CONE_TOP) / (1 - CONE_TOP);
  const dome = shape === 'flat' ? 1 - s ** 4 : 1 - s * s;
  return dome * (1 - BELL_BLEND) + dome * dome * BELL_BLEND;
}

export function deriveShape(spec: CymbalSpec): CymbalShape {
  const info = CYMBAL_TYPES[spec.type];
  const radius = (spec.diameter * INCH) / 2;
  const hasBell = spec.bellShape !== 'none';
  const bellRadius = hasBell ? radius * lerp(SHAPE_RANGES.bellDiameterRatio, spec.bellSize) : 0;
  const bellHeight = bellRadius * lerp(SHAPE_RANGES.bellHeightRatio, spec.bellHeight);
  const bowHeight = radius * lerp(SHAPE_RANGES.bowHeightRatio, spec.profile);
  const flangeStart = radius * (1 - info.flange);
  const edgeRatio = lerp(SHAPE_RANGES.edgeThicknessRatio, spec.taper);
  const mass = spec.grams
    ? spec.grams / 1000
    : (WEIGHT_CLASSES[spec.weight].grams20 / 1000) * (spec.diameter / 20) ** 2;

  const bow = (r: number): number => bowHeight * (1 - (r / radius) ** 2);
  const height = (r: number): number => {
    if (r > flangeStart) return bow(flangeStart) + (bow(flangeStart) - bow(r)) * FLANGE_LIFT;
    if (r < bellRadius) return bow(r) + bellHeight * bellCurve(spec.bellShape, r / bellRadius);
    return bow(r);
  };

  // Thickness relative to the centre: constant over the bell and the flange, linear in between
  const taperSpan = Math.max(flangeStart - bellRadius, 1e-6);
  const relThickness = (r: number): number => {
    const t = Math.min(1, Math.max(0, (r - bellRadius) / taperSpan));
    return 1 + (edgeRatio - 1) * t;
  };

  // Mass = density × ∫ 2πr · thickness · ds along the meridian; solve for the centre thickness
  let relVolume = 0;
  const dr = (radius - HOLE_RADIUS) / MASS_STEPS;
  let prevH = height(HOLE_RADIUS);
  for (let i = 0; i < MASS_STEPS; i++) {
    const r0 = HOLE_RADIUS + i * dr;
    const nextH = height(r0 + dr);
    const rMid = r0 + dr * 0.5;
    relVolume += 2 * Math.PI * rMid * relThickness(rMid) * Math.hypot(dr, nextH - prevH);
    prevH = nextH;
  }
  const centerThickness = mass / (METALS[spec.alloy].density * relVolume);

  return {
    radius,
    holeRadius: HOLE_RADIUS,
    bellRadius,
    bellHeight,
    bowHeight,
    flangeStart,
    mass,
    centerThickness,
    edgeThickness: centerThickness * edgeRatio,
    height,
    thickness: (r) => centerThickness * relThickness(r),
  };
}

/**
 * Closed outline of the cymbal cross-section in the (radius, y) half-plane: top surface from the
 * hole outwards, rounded edge, bottom surface back inwards, then the wall of the hole.
 * Hard corners carry two points with different normals.
 */
export interface Meridian {
  count: number;
  /** (r, y) pairs */
  positions: Float32Array;
  /** (nr, ny) unit normals */
  normals: Float32Array;
}

export function buildMeridian(shape: CymbalShape, radialSamples: number): Meridian {
  const n = Math.max(8, Math.floor(radialSamples));
  const count = (n + 1) * 2 + (EDGE_CAP_SEGMENTS - 1) + 2;
  const positions = new Float32Array(count * 2);
  const normals = new Float32Array(count * 2);
  let cursor = 0;
  const push = (r: number, y: number, nr: number, ny: number): void => {
    positions[cursor] = r;
    positions[cursor + 1] = y;
    normals[cursor] = nr;
    normals[cursor + 1] = ny;
    cursor += 2;
  };

  const span = shape.radius - shape.holeRadius;
  const eps = span / (n * 4);
  // Upward unit normal of the mid surface, from a central difference clamped to the outline
  const frame = (r: number): [nr: number, ny: number] => {
    const r0 = Math.max(shape.holeRadius, r - eps);
    const r1 = Math.min(shape.radius, r + eps);
    const slope = (shape.height(r1) - shape.height(r0)) / (r1 - r0);
    const inv = 1 / Math.hypot(slope, 1);
    return [-slope * inv, inv];
  };
  const sample = (i: number, side: 1 | -1): void => {
    const r = shape.holeRadius + (span * i) / n;
    const [nr, ny] = frame(r);
    const half = shape.thickness(r) * 0.5 * side;
    // On a sloped bell the offset would lean into the mounting hole
    push(Math.max(shape.holeRadius, r + nr * half), shape.height(r) + ny * half, nr * side, ny * side);
  };

  for (let i = 0; i <= n; i++) sample(i, 1);

  // Half-round edge joining the top to the bottom
  const [edgeNr, edgeNy] = frame(shape.radius);
  const edgeY = shape.height(shape.radius);
  const edgeHalf = shape.thickness(shape.radius) * 0.5;
  for (let k = 1; k < EDGE_CAP_SEGMENTS; k++) {
    const a = (Math.PI * k) / EDGE_CAP_SEGMENTS;
    // Rotate from the top normal towards the outward tangent (ny, -nr) and on to the bottom normal
    const dirR = Math.cos(a) * edgeNr + Math.sin(a) * edgeNy;
    const dirY = Math.cos(a) * edgeNy - Math.sin(a) * edgeNr;
    push(shape.radius + dirR * edgeHalf, edgeY + dirY * edgeHalf, dirR, dirY);
  }

  for (let i = n; i >= 0; i--) sample(i, -1);

  // Wall of the mounting hole, facing the axis
  const holeHalf = shape.thickness(shape.holeRadius) * 0.5;
  const holeY = shape.height(shape.holeRadius);
  push(shape.holeRadius, holeY - holeHalf, -1, 0);
  push(shape.holeRadius, holeY + holeHalf, -1, 0);

  return { count, positions, normals };
}
