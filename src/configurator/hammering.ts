import type { CymbalSpec } from './CymbalSpec';
import { HAMMER_RANGES, MAX_HAMMER_BLOWS } from './catalog';
import type { CymbalShape } from './profile';

/** Floats per blow: x, z (metres from the axis), radius (metres), relative depth 0..1, aspect, rotation. */
export const BLOW_STRIDE = 6;

export interface HammerBlows {
  count: number;
  data: Float32Array;
  /** Depth in metres of a blow with relative depth 1 */
  maxDepth: number;
  /** Mean mark radius in metres */
  radius: number;
}

const lerp = (range: readonly [number, number], t: number): number =>
  range[0] + (range[1] - range[0]) * t;

/** Depth in metres of the deepest marks for a spec. */
export function hammerDepthOf(spec: CymbalSpec): number {
  return lerp(HAMMER_RANGES.depth, spec.hammerDepth);
}

/** Small deterministic PRNG (mulberry32): the same seed always hammers the same cymbal. */
function createRandom(seed: number): () => number {
  let state = (seed * 0x9e3779b1 + 0x85ebca6b) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Lays out the hammer blows of a cymbal from its spec.
 * - `hand`: irregular, with a minimum spacing so marks cluster without piling up, uneven in size and depth
 * - `rings`: concentric rings with constant spacing between marks, as rolled in by a machine
 * - `spokes`: radial rows that spread apart towards the edge
 */
export function generateHammerBlows(spec: CymbalSpec, shape: CymbalShape): HammerBlows {
  const radius = lerp(HAMMER_RANGES.radius, spec.hammerSize);
  const maxDepth = hammerDepthOf(spec);
  const empty: HammerBlows = { count: 0, data: new Float32Array(0), maxDepth, radius };
  if (spec.hammerPattern === 'none') return empty;

  const random = createRandom(spec.hammerSeed);
  const coverage = lerp(HAMMER_RANGES.coverage, spec.hammerDensity);
  const inner =
    spec.hammerBell && shape.bellRadius > 0
      ? shape.holeRadius + radius * 1.5
      : Math.max(shape.bellRadius, shape.holeRadius) + radius;
  const outer = shape.radius - radius * 0.6;
  if (outer <= inner) return empty;

  const area = Math.PI * (outer * outer - inner * inner);
  const target = Math.min(MAX_HAMMER_BLOWS, Math.round((coverage * area) / (Math.PI * radius * radius)));
  const data = new Float32Array(target * BLOW_STRIDE);
  let count = 0;
  const hand = spec.hammerPattern === 'hand';
  const push = (x: number, z: number): void => {
    if (count >= target) return;
    const o = count * BLOW_STRIDE;
    data[o] = x;
    data[o + 1] = z;
    // A hand varies the force and the angle of every blow; a machine barely does
    data[o + 2] = radius * (hand ? 0.62 + random() * 0.76 : 0.95 + random() * 0.1);
    data[o + 3] = hand ? 0.23 + random() ** 1.25 * 0.77 : 0.85 + random() * 0.15;
    data[o + 4] = hand ? 1 + random() * 0.66 : 1;
    data[o + 5] = random() * Math.PI;
    count++;
  };

  // Centre distance between neighbouring marks that yields the requested coverage
  const spacing = radius * Math.sqrt(Math.PI / coverage);

  if (hand) {
    // Let strokes run together in short groups without repeatedly striking one spot.
    const minDist = spacing * 0.48;
    const cell = minDist / Math.SQRT2;
    const side = Math.ceil((outer * 2) / cell);
    const grid = new Int32Array(side * side).fill(-1);
    const maxAttempts = target * 14;
    for (let attempt = 0; attempt < maxAttempts && count < target; attempt++) {
      const follow = count > 0 && random() < 0.42;
      const r = follow
        ? spacing * (0.53 + random() * 0.64)
        : Math.sqrt(inner * inner + random() * (outer * outer - inner * inner));
      const a = random() * Math.PI * 2;
      const last = (count - 1) * BLOW_STRIDE;
      const x = Math.cos(a) * r + (follow ? data[last]! : 0);
      const z = Math.sin(a) * r + (follow ? data[last + 1]! : 0);
      if (follow && (x * x + z * z < inner * inner || x * x + z * z > outer * outer)) continue;
      const gx = Math.floor((x + outer) / cell);
      const gz = Math.floor((z + outer) / cell);
      let free = true;
      for (let dz = -2; dz <= 2 && free; dz++) {
        for (let dx = -2; dx <= 2 && free; dx++) {
          const cx = gx + dx;
          const cz = gz + dz;
          if (cx < 0 || cz < 0 || cx >= side || cz >= side) continue;
          const other = grid[cz * side + cx]!;
          if (other < 0) continue;
          const ox = data[other * BLOW_STRIDE]! - x;
          const oz = data[other * BLOW_STRIDE + 1]! - z;
          if (ox * ox + oz * oz < minDist * minDist) free = false;
        }
      }
      if (!free) continue;
      grid[gz * side + gx] = count;
      push(x, z);
    }
  } else if (spec.hammerPattern === 'rings') {
    const rings = Math.max(1, Math.round((outer - inner) / spacing));
    for (let i = 0; i < rings; i++) {
      const r = inner + ((i + 0.5) / rings) * (outer - inner);
      const marks = Math.max(3, Math.round((Math.PI * 2 * r) / spacing));
      const phase = random() * Math.PI * 2;
      for (let k = 0; k < marks; k++) {
        const a = phase + (k / marks) * Math.PI * 2 + (random() - 0.5) * 0.08 * (spacing / r);
        const rr = r + (random() - 0.5) * 0.08 * spacing;
        push(Math.cos(a) * rr, Math.sin(a) * rr);
      }
    }
  } else {
    // Spokes touch at the inner radius, so they open up towards the edge
    const spokes = Math.max(6, Math.round((Math.PI * 2 * inner) / (radius * 2.1)));
    const step = (spacing * spacing) / (((Math.PI * 2) / spokes) * ((inner + outer) / 2));
    const marks = Math.max(1, Math.floor((outer - inner) / step));
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      for (let k = 0; k <= marks; k++) {
        const r = inner + k * step + (random() - 0.5) * 0.06 * step;
        const aa = a + ((random() - 0.5) * 0.04 * radius) / r;
        push(Math.cos(aa) * r, Math.sin(aa) * r);
      }
    }
  }

  return { count, data: data.subarray(0, count * BLOW_STRIDE), maxDepth, radius };
}
