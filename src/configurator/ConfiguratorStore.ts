import { Signal } from '@core/Signal';
import { type CymbalSpec, createSpec, normalizeSpec, SHAPE_FIELDS, specsEqual } from './CymbalSpec';

/** Single source of truth for the cymbal being configured. */
export class ConfiguratorStore {
  readonly onChange = new Signal<[spec: CymbalSpec, previous: CymbalSpec]>();

  private current: CymbalSpec;

  constructor(initial: CymbalSpec = createSpec()) {
    this.current = normalizeSpec(initial);
  }

  get spec(): Readonly<CymbalSpec> {
    return this.current;
  }

  /** Applies a partial change. Switching type resets the shape to the defaults of the new type and keeps the surface. */
  update(patch: Partial<CymbalSpec>): void {
    const changesType = patch.type !== undefined && patch.type !== this.current.type;
    const kept: Partial<CymbalSpec> = { ...this.current };
    if (changesType) for (const field of SHAPE_FIELDS) delete kept[field];
    if (patch.weight !== undefined || patch.diameter !== undefined) delete kept.grams;
    const next = normalizeSpec({ ...kept, ...patch });
    if (specsEqual(next, this.current)) return;
    const previous = this.current;
    this.current = next;
    this.onChange.dispatch(next, previous);
  }

  dispose(): void {
    this.onChange.clear();
  }
}
