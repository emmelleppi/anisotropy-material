import type { FloatNode, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import {
  abs,
  cameraPosition,
  clamp,
  dot,
  Fn,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  reflect,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FLOOR_DEPTH, STAND_FEET } from './studio';

/** Where the floor has faded into the backdrop, in metres from the stand */
const FLOOR_RADIUS = 3.4;
const PLANK_WIDTH = 0.11;
const SEAM_WIDTH = 0.0015;
/** Diameter of the lens opening that defocuses the seams, in metres: about a 50 mm lens at f/2 */
const LENS_APERTURE = 0.025;
/**
 * Where the key light of the baked studio throws the shadow of the cymbal, per metre of height.
 * Follows the `key` panel of `scripts/assets/bake_studio_env.py`.
 */
const KEY_SHADOW_OFFSET = [0.54 / 0.86, 0.68 / 0.86] as const;
/** How fast the edge of a shadow softens with the height of what casts it: the key is a softbox */
const PENUMBRA = 0.24;
/**
 * The parts of the stand thick enough to shade the floor, as segments from (x, z, height) to
 * (x, z, height) with a radius: the pole and the three low blades. Sizes as in
 * `scripts/assets/build_stand.py`.
 */
const STAND_SHADOWS: readonly (readonly [readonly number[], readonly number[], number])[] = [
  [[0, 0, 0.026], [0, 0, FLOOR_DEPTH], 0.0095],
  ...STAND_FEET.map(([x, z]) => [[x / 18, z / 18, 0.026], [x, z, 0.0125], 0.008] as const),
];

export interface StudioFloor {
  mesh: THREE.Mesh;
  setCymbalRadius(radius: number): void;
  setGain(studioGain: number): void;
  dispose(): void;
}

/**
 * Dark satin floorboards under the stand, as in the baked studio. Lit by the same environment,
 * with the shadow of the cymbal drawn analytically: a disc overhead is all there is to occlude.
 * Fades out with distance, so it has no edge against the backdrop.
 */
export function createStudioFloor(envMap: THREE.Texture, cymbalRadius: number): StudioFloor {
  /** radius of the cymbal, studio gain */
  const uFloor = uniform(new THREE.Vector2(cymbalRadius, 1));
  const studioRadiance = createStudio(envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uFloor.y);
  const up = vec3(0.0, 1.0, 0.0);

  const material = new THREE.MeshBasicNodeMaterial();
  material.transparent = true;
  material.depthWrite = false;

  const p = positionWorld.xz;
  const distance = length(p);
  material.colorNode = Fn(() => {
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const noV = clamp(dot(up, V), 0.001, 1.0);
    const radius = uFloor.x;

    // Boards: each a slightly different tone, with a dark seam between neighbours
    const across = p.y.div(PLANK_WIDTH);
    const board = floor(across);
    const tone = fract(sin(board.mul(91.7)).mul(43758.5453))
      .mul(0.3)
      .add(0.85);
    const toSeam = abs(fract(across).sub(0.5)).oneMinus().sub(0.5).mul(PLANK_WIDTH);
    // The lens is focused on the cymbal: down here a seam is spread over the blur circle of a
    // wide aperture, and fades by as much as it widens
    const toCamera = length(cameraPosition.sub(positionWorld));
    const focus = max(length(cameraPosition), float(0.05));
    const blur = abs(toCamera.sub(focus)).div(focus).mul(LENS_APERTURE).add(fwidth(p.y)).add(SEAM_WIDTH);
    const seam = smoothstep(0.0, blur, toSeam)
      .oneMinus()
      .mul(float(SEAM_WIDTH).div(blur))
      .mul(0.7)
      .oneMinus();
    const albedo = vec3(0.053, 0.055, 0.059).mul(tone).mul(seam);

    // Shadow of the cymbal from the key light, wide and soft as a softbox makes it, and the share
    // of the sky the disc hides from the floor right under it
    const keyCentre = vec2(KEY_SHADOW_OFFSET[0] * FLOOR_DEPTH, KEY_SHADOW_OFFSET[1] * FLOOR_DEPTH);
    const keyShadow = smoothstep(radius.sub(0.22), radius.add(0.3), length(p.sub(keyCentre)));
    const covered = radius.mul(radius).div(
      radius
        .mul(radius)
        .add(distance.mul(distance))
        .add(FLOOR_DEPTH ** 2)
    );
    // The stand: each part throws a line that widens and fades the higher up it started
    let keyLight: FloatNode = keyShadow;
    let near: FloatNode = float(1.0);
    for (const [from, to, thickness] of STAND_SHADOWS) {
      const a = vec2(
        from[0]! + KEY_SHADOW_OFFSET[0] * from[2]!,
        from[1]! + KEY_SHADOW_OFFSET[1] * from[2]!
      );
      const b = vec2(to[0]! + KEY_SHADOW_OFFSET[0] * to[2]!, to[1]! + KEY_SHADOW_OFFSET[1] * to[2]!);
      const along = b.sub(a);
      const t = clamp(dot(p.sub(a), along).div(dot(along, along)), 0.0, 1.0);
      const width = mix(float(from[2]!), float(to[2]!), t).mul(PENUMBRA).add(thickness);
      const away = length(p.sub(a).sub(along.mul(t)));
      // Thin next to its own penumbra, a part only dims the floor by the share it covers
      const dark = smoothstep(0.0, width, away)
        .oneMinus()
        .mul(clamp(float(thickness * 2.5).div(width), 0.0, 1.0));
      // Close to the floor it also hides the room from the varnish
      near = near.mul(dark.mul(0.32).oneMinus());
      keyLight = keyLight.mul(dark.mul(0.9).oneMinus());
    }
    const shade = keyLight.mul(0.5).add(0.5).mul(covered.mul(1.5).oneMinus());
    // Contact stays under the socket, steel and rubber, independent of the key.
    let contact: FloatNode = smoothstep(0.012, 0.056, distance);
    for (const [x, z] of STAND_FEET) {
      const reach = Math.hypot(x, z);
      const along = dot(p, vec2(x / reach, z / reach));
      const across = dot(p, vec2(-z / reach, x / reach));
      const shoe = vec2(along.sub(reach), across).abs().sub(vec2(0.0185, 0.006)).max(0);
      const leg = length(vec2(along.sub(clamp(along, 0, reach)), across));
      const underLeg = smoothstep(0, 0.022, leg).mul(0.43).add(0.57);
      contact = min(contact, min(underLeg, smoothstep(0.002, 0.026, length(shoe))));
    }

    const diffuse = albedo.mul(studio(up, float(1.2))).mul(shade);
    // Satin varnish: a blurred picture of the lamps, stronger at a glancing angle
    // and with the dark underside of the cymbal in it wherever the mirrored ray meets the disc
    const R = reflect(V.negate(), up);
    const meets = p.add(R.xz.mul(float(FLOOR_DEPTH).div(max(R.y, float(1e-3)))));
    const mirrored = smoothstep(radius.mul(0.9), radius.mul(1.1), length(meets)).mul(0.9).add(0.1);
    const varnish = studio(R, float(0.65))
      .mul(0.32)
      .mul(envBrdf(vec3(0.04), float(0.45), noV))
      .mul(mirrored);
    return diffuse.add(varnish.mul(seam)).mul(contact.mul(0.7).add(0.3)).mul(near);
  })();
  material.opacityNode = smoothstep(FLOOR_RADIUS * 0.3, FLOOR_RADIUS, distance).oneMinus();

  const geometry = new THREE.CircleGeometry(FLOOR_RADIUS, 48);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -FLOOR_DEPTH, 0);
  const mesh = new THREE.Mesh(geometry, material);

  return {
    mesh,
    setCymbalRadius(radius) {
      uFloor.value.x = radius;
    },
    setGain(studioGain) {
      uFloor.value.y = studioGain;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
