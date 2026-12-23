import type { CymbalSpec } from './CymbalSpec';
import { LATHE_STYLES } from './catalog';
import type { CymbalShape } from './profile';

export function canPredict(spec: CymbalSpec) {
  if (spec.alloy !== 'b20' || spec.bellShape !== 'round') return false;
  switch (spec.type) {
    case 'crash':
      return true;
    case 'ride':
      return spec.diameter <= 23;
    case 'splash':
      return spec.diameter >= 8;
    default:
      return false;
  }
}

/** Dimensionless predictors shared by the batch renderer and the player.
 * The first five describe geometry; the rest describe surface treatments.
 * No preset id, fitted EQ, or audio-derived parameters enter this vector. */
export function buildFeatures(spec: CymbalSpec, shape: CymbalShape) {
  if (!canPredict(spec)) return;
  const hammer = spec.hammerPattern !== 'none';
  const cut = spec.latheTop !== 'none';
  const bell = shape.bellRadius > 0;
  const size = spec.type === 'ride' ? 21 : spec.type === 'splash' ? 10 : 18;
  return [
    (spec.diameter - size) / 2,
    (shape.mass * (20 / spec.diameter) ** 2 - 1.8) / 0.5,
    shape.bowHeight / shape.radius / 0.14,
    shape.bellRadius / shape.radius / 0.14,
    shape.bellHeight / shape.radius / 0.06,
    hammer ? spec.hammerDensity : 0,
    hammer ? spec.hammerSize : 0,
    hammer ? spec.hammerDepth : 0,
    Number(spec.hammerPattern === 'rings'),
    Number(cut),
    cut ? LATHE_STYLES[spec.latheTop].pitch * 1000 : 0,
    Number(cut && spec.latheCoverage === 'edge'),
    Number(bell && cut && spec.latheCoverage !== 'edge' && spec.latheRawBell),
    Number(spec.finish === 'brilliant'),
  ];
}
