import type { CymbalSpec } from './CymbalSpec';
import { WEIGHT_CLASS_IDS, WEIGHT_CLASSES } from './catalog';
import data from './matchEQ.json';
import { specFromQuery } from './urlState';
import zildjian from './zildjianEQ.json';

export type SoundEngine = 'hybrid' | 'neural' | 'matched' | 'predictive';
export const DEFAULT_SOUND: SoundEngine = 'predictive';
export function soundEngine(value: string | null): SoundEngine {
  return value === 'matched' || value === 'neural' || value === 'hybrid' ? value : DEFAULT_SOUND;
}

export interface ResponseCurve {
  hard: number[][];
  soft: number[][];
  middle?: number[][];
}
export interface ResponseEQ extends ResponseCurve {
  hardVelocity: number;
  softVelocity?: number;
  bow?: ResponseCurve;
  bell?: ResponseCurve;
}
interface Reference extends ResponseEQ {
  id: string;
  query: string;
  model?: string;
}
// The worker receives only the selected reference in AcousticModel.
const references = /* @__PURE__ */ ([...data, ...zildjian] as Reference[]).map((eq) => ({
  eq,
  spec: specFromQuery(eq.query),
}));

export const matchPresets = /* @__PURE__ */ references.map(({ eq, spec }) => ({
  id: eq.id,
  name: eq.model ? `Zildjian ${eq.model}` : `Paiste ${eq.id}`,
  spec,
}));

/** Search all compatible presets. Widths are heuristics; the recordings
 * do not contain controlled manufacturing sweeps. */
export function acousticMatch(spec: CymbalSpec, excluded?: ReadonlySet<string>) {
  let best: Reference | undefined;
  let closest = 1;
  const bell = spec.bellShape !== 'none';
  const hammer = spec.hammerPattern !== 'none';
  const turned = spec.latheTop !== 'none';
  for (const { eq, spec: ref } of references) {
    if (
      excluded?.has(eq.id) ||
      ref.alloy !== spec.alloy ||
      ref.type !== spec.type ||
      (ref.latheTop === 'none') !== (spec.latheTop === 'none')
    )
      continue;
    const distance =
      ((spec.diameter - ref.diameter) / 4) ** 2 +
      (spec.grams
        ? ((spec.grams * (20 / spec.diameter) ** 2 - WEIGHT_CLASSES[ref.weight].grams20) / 650) ** 2
        : ((WEIGHT_CLASS_IDS.indexOf(spec.weight) - WEIGHT_CLASS_IDS.indexOf(ref.weight)) / 3) ** 2) +
      (spec.bellShape === ref.bellShape ? 0 : 0.25) +
      (bell ? (spec.bellSize - ref.bellSize) ** 2 + (spec.bellHeight - ref.bellHeight) ** 2 : 0) +
      (spec.profile - ref.profile) ** 2 +
      (spec.taper - ref.taper) ** 2 +
      (hammer
        ? (spec.hammerDensity - ref.hammerDensity) ** 2 +
          (spec.hammerDepth - ref.hammerDepth) ** 2 +
          (spec.hammerSize - ref.hammerSize) ** 2
        : 0) +
      (spec.hammerPattern === ref.hammerPattern ? 0 : 0.15) +
      (hammer && bell && spec.hammerBell !== ref.hammerBell ? 0.05 : 0) +
      (spec.latheTop === ref.latheTop ? 0 : 0.1) +
      (spec.latheBottom === ref.latheBottom ? 0 : 0.1) +
      (turned && spec.latheCoverage !== ref.latheCoverage ? 0.1 : 0) +
      (turned && bell && spec.latheCoverage !== 'edge' && spec.latheRawBell !== ref.latheRawBell
        ? 0.05
        : 0) +
      (spec.finish === ref.finish ? 0 : 0.1);
    if (distance < closest) {
      closest = distance;
      best = eq;
    }
  }
  if (best) return { eq: best, mix: (1 - closest) ** 2 };
}
