import { Signal } from '@core/Signal';
import { type CymbalSpec, createSpec, normalizeSpec, specsEqual } from './CymbalSpec';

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

  /** Applies a partial change. Switching type resets every field not given to the defaults of the new type. */
  update(patch: Partial<CymbalSpec>): void {
    const changesType = patch.type !== undefined && patch.type !== this.current.type;
    const next = normalizeSpec(changesType ? patch : { ...this.current, ...patch });
    if (specsEqual(next, this.current)) return;
    const previous = this.current;
    this.current = next;
    this.onChange.dispatch(next, previous);
  }

  dispose(): void {
    this.onChange.clear();
  }
}
