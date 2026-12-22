import type { FloatNode, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import {
  acos,
  atan,
  clamp,
  exp2,
  float,
  floor,
  log2,
  max,
  min,
  mix,
  texture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type * as THREE from 'three/webgpu';
import { STUDIO_IRRADIANCE } from './studioIrradiance';

const TWO_PI = Math.PI * 2;

/** Height of the cymbal above the floor of the baked studio, in metres */
export const FLOOR_DEPTH = 1.1;
/** Where the three feet of the stand touch the floor: (x, z) in metres */
export const STAND_FEET: readonly (readonly [number, number])[] = [30, 150, 270].map((degrees) => {
  const angle = (degrees * Math.PI) / 180;
  return [Math.cos(angle) * 0.36, Math.sin(angle) * 0.36] as const;
});

/** Radius of the felt washers that hold the cymbal, in metres */
export const FELT_RADIUS = 0.019;

/** Karis' analytic fit of the split-sum environment BRDF: no lookup texture. */
export function envBrdf(f0: Vec3Node, roughness: FloatNode, noV: FloatNode): Vec3Node {
  const r = vec4(-1.0, -0.0275, -0.572, 0.022)
    .mul(roughness)
    .add(vec4(1.0, 0.0425, 1.04, -0.04));
  const a004 = min(r.x.mul(r.x), exp2(noV.mul(-9.28)))
    .mul(r.x)
    .add(r.y);
  const scale = a004.mul(-1.04).add(r.z);
  const bias = a004.mul(1.04).add(r.w);
  return f0.mul(scale).add(bias);
}

/**
 * Layout of `studio-env.png`, as written by `scripts/assets/bake_studio_env.py`: equirectangular
 * levels stacked top to bottom, each half the size of the one above and blurred twice as wide.
 */
const ENV_SIZE = 512;
const ENV_LEVELS = 6;
/** Gaussian sigma of level 0, in radians */
const ENV_SIGMA0 = 0.03;
const ENV_MAX_RADIANCE = 32;
/** Converts the half width of a soft edge, as the material thinks of blur, to a Gaussian sigma */
const BLUR_TO_SIGMA = 0.6;

/**
 * Radiance of the studio along `dir`, blurred by `blur`. The levels are prefiltered offline in
 * linear light, so there is no float texture, no mip chain and no PMREM at runtime: two fetches
 * of an 8-bit map, which is what lets the lobe afford several taps.
 */
export function createStudio(envMap: THREE.Texture): (dir: Vec3Node, blur: FloatNode) => Vec3Node {
  const halfTexel = 0.5 / ENV_SIZE;
  const fetchLevel = (u: FloatNode, v: FloatNode, level: FloatNode): Vec3Node => {
    const scale = exp2(level.negate());
    // Keep half a texel inside the level: its neighbours in the atlas are other levels
    const au = clamp(u.mul(scale), halfTexel, scale.sub(halfTexel));
    const av = clamp(v.mul(scale).mul(0.5), halfTexel, scale.mul(0.5).sub(halfTexel)).add(
      scale.oneMinus()
    );
    const encoded = texture(envMap, vec2(au, av)).rgb;
    return encoded.mul(encoded).mul(ENV_MAX_RADIANCE);
  };
  return (dir, blur) => {
    const u = atan(dir.x, dir.z.negate())
      .mul(1 / TWO_PI)
      .add(0.5);
    const v = acos(clamp(dir.y, -1.0, 1.0)).mul(1 / Math.PI);
    const lod = clamp(log2(max(blur.mul(BLUR_TO_SIGMA / ENV_SIGMA0), float(1.0))), 0.0, ENV_LEVELS - 1);
    const lower = floor(lod);
    const upper = min(lower.add(1.0), float(ENV_LEVELS - 1));
    return mix(fetchLevel(u, v, lower), fetchLevel(u, v, upper), lod.sub(lower));
  };
}

/**
 * Radiance of a white matt surface facing `n` in the baked studio: the cosine-weighted light of
 * the whole room, from the spherical harmonics the bake writes next to the environment map.
 */
export function studioIrradiance(n: Vec3Node): Vec3Node {
  const c = STUDIO_IRRADIANCE.map(([r, g, b]) => vec3(r, g, b));
  const terms: FloatNode[] = [
    n.y,
    n.z,
    n.x,
    n.x.mul(n.y),
    n.y.mul(n.z),
    n.z.mul(n.z).mul(3.0).sub(1.0),
    n.x.mul(n.z),
    n.x.mul(n.x).sub(n.y.mul(n.y)),
  ];
  let sum: Vec3Node = c[0]!;
  for (let i = 0; i < terms.length; i++) sum = sum.add(c[i + 1]!.mul(terms[i]!));
  return max(sum, vec3(0.0));
}
