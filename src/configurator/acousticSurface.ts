import type { CymbalSpec, LatheStyle } from './CymbalSpec';
import { LATHE_STYLES } from './catalog';
import type { CymbalShape } from './profile';

// Relative to the fully turned reference crash. These high-frequency level
// estimates are deliberately separate from the mechanical groove calculation.
const CUT_DB: Record<LatheStyle, number> = {
  none: -5.2,
  skim: -2.6,
  fine: -1.3,
  traditional: 0,
  wide: 1.6,
};
const RINGS = 64;

/** Variance of the two sinusoidal cuts, in m². For a tool slope s and pitch p,
 * the corresponding height amplitude is s*p/(2*pi). */
function variance(style: LatheStyle): number {
  const tool = LATHE_STYLES[style];
  return ((tool.pitch * tool.slope) ** 2 + (tool.wavePitch * tool.waveSlope) ** 2) / (8 * Math.PI ** 2);
}

/** Same radial masks as the upper face in cymbal/material.ts. The underside
 * is machined independently, including underneath an unturned bell. */
function cutAt(spec: CymbalSpec, bell: number, x: number): boolean {
  if (spec.latheTop === 'none' || (spec.latheRawBell && x < bell)) return false;
  if (spec.latheCoverage === 'edge') return x >= 0.5825;
  if (spec.latheCoverage === 'bands') return (x * 4 + 0.25) % 1 < 0.25 || (x * 4 + 0.25) % 1 > 0.75;
  return true;
}

export function acousticSurface(spec: CymbalSpec, shape: CymbalShape) {
  const bell = shape.bellRadius / shape.radius;
  const top = variance(spec.latheTop);
  const bottom = variance(spec.latheBottom);
  const reference = 2 * variance('traditional');
  const contact = new Float32Array(RINGS);
  const compliance = new Float32Array(RINGS);
  let total = 0;
  let raw = 0;
  let tone = 0;
  let flex = 0;
  for (let i = 0; i < RINGS; i++) {
    const x = (i + 0.5) / RINGS;
    const r = x * shape.radius;
    const turned = cutAt(spec, bell, x);
    const weight = r < shape.holeRadius ? 0 : x;
    const thickness = shape.thickness(r);
    // At fixed final mass, the inverse bending stiffness is proportional to
    // mean(h^-3). Keep the second-order term; normalise to the reference tool.
    const base = thickness ** 2 + 6 * reference;
    const relative = (thickness ** 2 + 6 * (bottom + (turned ? top : 0))) / base;
    compliance[i] = relative;
    contact[i] = CUT_DB[turned ? spec.latheTop : 'none'];
    total += weight;
    tone += weight * contact[i]!;
    flex += weight * relative;
    if (!turned) raw += weight;
  }
  return {
    contact,
    compliance,
    meanCompliance: flex / total,
    rawFraction: raw / total,
    topDb: tone / total,
    bottomDb: CUT_DB[spec.latheBottom],
  };
}

/** Average over the finite contact footprint, including across turn boundaries. */
export function contactDb(contact: Float32Array, x: number): number {
  const p = Math.max(0, Math.min(contact.length - 1, x * contact.length - 0.5));
  const i = Math.min(contact.length - 2, Math.floor(p));
  return contact[i]! + (contact[i + 1]! - contact[i]!) * (p - i);
}
