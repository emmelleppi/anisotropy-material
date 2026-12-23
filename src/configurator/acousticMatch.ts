import type { CymbalSpec } from './CymbalSpec';
import { WEIGHT_CLASS_IDS } from './catalog';
import data from './matchEQ.json';
import { specFromQuery } from './urlState';

export type SoundEngine = 'hybrid' | 'neural' | 'matched';
export function soundEngine(value: string | null): SoundEngine {
  return value === 'matched' || value === 'neural' ? value : 'hybrid';
}

interface Reference {
  id: string;
  query: string;
  hardVelocity: number;
  hard: number[][];
  soft: number[][];
}
const references = (data as Reference[]).map((eq) => ({ eq, spec: specFromQuery(eq.query) }));

/** Local support around each measured B8 example. Widths are conservative
 * heuristics; the kit does not contain controlled manufacturing sweeps. */
export function acousticMatch(spec: CymbalSpec) {
  if (spec.alloy !== 'b8') return;
  for (const { eq, spec: ref } of references) {
    if (ref.type !== spec.type || (ref.latheTop === 'none') !== (spec.latheTop === 'none')) continue;
    const distance =
      ((spec.diameter - ref.diameter) / 4) ** 2 +
      ((WEIGHT_CLASS_IDS.indexOf(spec.weight) - WEIGHT_CLASS_IDS.indexOf(ref.weight)) / 3) ** 2 +
      (spec.profile - ref.profile) ** 2 +
      (spec.taper - ref.taper) ** 2 +
      (spec.hammerDensity - ref.hammerDensity) ** 2 +
      (spec.hammerDepth - ref.hammerDepth) ** 2 +
      (spec.hammerSize - ref.hammerSize) ** 2 +
      (spec.hammerPattern === ref.hammerPattern ? 0 : 0.15) +
      (spec.latheTop === ref.latheTop ? 0 : 0.1) +
      (spec.latheBottom === ref.latheBottom ? 0 : 0.1) +
      (spec.finish === ref.finish ? 0 : 0.1);
    if (distance < 1) return { eq, mix: (1 - distance) ** 2 };
  }
}
