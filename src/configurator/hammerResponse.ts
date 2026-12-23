import { BLOW_STRIDE, type HammerBlows } from './hammering';
import type { CymbalShape } from './profile';

/** Project the marks onto the angular harmonics of the squared displacement.
 * cos²(mθ) contains DC and order 2m. Keep radial information so every
 * bending branch samples its own area of cold-worked metal. */
export function hammerResponse(blows: HammerBlows, shape: CymbalShape, rings: number, orders: number) {
  const mean = new Float32Array(rings);
  const re = new Float32Array(rings * orders);
  const im = new Float32Array(rings * orders);
  const marks = new Float32Array(blows.count * BLOW_STRIDE);
  const d = blows.data;
  let slopeEnergy = 0;
  for (let i = 0; i < marks.length; i += BLOW_STRIDE) {
    const x = d[i]! / shape.radius,
      z = d[i + 1]! / shape.radius;
    const r = Math.hypot(x, z);
    const a = d[i + 2]! / shape.radius,
      aspect = d[i + 4]!;
    const depth = d[i + 3]! * blows.maxDepth;
    // Area times mean squared surface slope of a similar elliptical bowl.
    // Radius cancels out; smaller dies leave more marks at equal coverage.
    slopeEnergy += ((depth / shape.radius) ** 2 * (aspect + 1 / aspect)) / 2;
    const strain = Math.min(1, depth / shape.thickness(r * shape.radius));
    marks[i] = x;
    marks[i + 1] = z;
    marks[i + 2] = 1 / a;
    marks[i + 3] = depth;
    marks[i + 4] = aspect;
    marks[i + 5] = d[i + 5]!;
    // Area of ellipse relative to annulus, times relative indentation.
    const area = (a * a * aspect * rings) / (2 * Math.max(r, 1 / rings));
    const theta = Math.atan2(z, x);
    const c = Math.cos(2 * theta),
      s = Math.sin(2 * theta);
    const radial = r * rings - 0.5;
    for (let j = Math.floor(radial); j <= Math.floor(radial) + 1; j++) {
      if (j < 0 || j >= rings) continue;
      const w = area * strain * (1 - Math.abs(j - radial));
      mean[j]! += w;
      let u = 1,
        v = 0;
      for (let m = 1; m < orders; m++) {
        const next = u * c - v * s;
        v = v * c + u * s;
        u = next;
        // A finite die averages short wavelengths around the circumference.
        const gain = w / (1 + ((m * a) / r) ** 2);
        re[m * rings + j]! += gain * u;
        im[m * rings + j]! += gain * v;
      }
    }
  }
  return { mean, re, im, marks, slope: Math.sqrt(slopeEnergy) };
}

/** Maximum relief at the contact, in metres. Match the oriented ellipse,
 * asymmetric shoulder and max blending of the visual hammer bake. */
export function dentDepth(marks: Float32Array, radius: number, angle: number): number {
  const x = radius * Math.cos(angle),
    z = radius * Math.sin(angle);
  let deepest = 0;
  for (let i = 0; i < marks.length; i += BLOW_STRIDE) {
    const dx = (x - marks[i]!) * marks[i + 2]!,
      dy = (marks[i + 1]! - z) * marks[i + 2]!;
    const aspect = marks[i + 4]!;
    if (dx * dx + dy * dy > aspect * aspect) continue;
    const a = marks[i + 5]!,
      c = Math.cos(a),
      s = Math.sin(a);
    const u = (dx * c + dy * s) / aspect,
      v = dy * c - dx * s;
    const lean = (aspect - 1) * Math.sin(7 * a) * 0.61 * Math.max(0, 1 - u * u - v * v);
    const bowl = Math.max(0, 1 - (u + lean) ** 2 - (v * (1 + lean * u)) ** 2);
    deepest = Math.max(deepest, marks[i + 3]! * bowl * bowl);
  }
  return deepest;
}
