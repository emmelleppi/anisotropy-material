import { type CymbalSpec, createSpec, normalizeSpec } from './CymbalSpec';

/** Short query keys, so a shared link stays readable. */
const KEYS = {
  type: 'type',
  diameter: 'size',
  weight: 'weight',
  bellShape: 'bell',
  bellSize: 'bs',
  bellHeight: 'bh',
  profile: 'pr',
  taper: 'tp',
} as const satisfies Record<keyof CymbalSpec, string>;

const NUMERIC = new Set<keyof CymbalSpec>(['diameter', 'bellSize', 'bellHeight', 'profile', 'taper']);

/** Reads a spec from a query string. Missing or invalid keys take the defaults of the cymbal type. */
export function specFromQuery(search: string): CymbalSpec {
  const params = new URLSearchParams(search);
  const raw: Partial<Record<keyof CymbalSpec, unknown>> = {};
  for (const field of Object.keys(KEYS) as Array<keyof CymbalSpec>) {
    const value = params.get(KEYS[field]);
    if (value === null || value === '') continue;
    raw[field] = NUMERIC.has(field) ? Number(value) : value;
  }
  return normalizeSpec(raw);
}

/**
 * Writes a spec into a query string, keeping unrelated keys (`debug`, `stats`, ...).
 * Only values that differ from the defaults of the type are written.
 */
export function specToQuery(spec: CymbalSpec, search = ''): string {
  const params = new URLSearchParams(search);
  const defaults = createSpec(spec.type);
  for (const field of Object.keys(KEYS) as Array<keyof CymbalSpec>) {
    const key = KEYS[field];
    const value = spec[field];
    if (field !== 'type' && value === defaults[field]) {
      params.delete(key);
    } else {
      params.set(key, typeof value === 'number' ? String(Number(value.toFixed(3))) : value);
    }
  }
  if (spec.type === 'crash') params.delete(KEYS.type);
  const out = params.toString().replace(/=(?=&|$)/g, '');
  return out ? `?${out}` : '';
}
