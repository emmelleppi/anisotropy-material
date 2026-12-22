import type { FloatNode, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import type { CymbalShape } from '@configurator/profile';
import {
  attribute,
  cameraPosition,
  clamp,
  dot,
  Fn,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  normalWorld,
  positionWorld,
  reflect,
  step,
  texture,
  uniform,
  vec3,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FELT_RADIUS, FLOOR_DEPTH, studioIrradiance } from './studio';

/** Part IDs packed into COLOR_0 in `scripts/assets/build_stand.py`. */
const FELT = 1;
const NYLON = 2;
const THREAD = 3;
const CAST = 4;

export interface CymbalMount {
  group: THREE.Group;
  /** Slides the hardware to the mounting hole of a new shape. */
  setShape(shape: CymbalShape): void;
  setGain(studioGain: number): void;
  dispose(): void;
}

/**
 * The stand modelled in Blender (`stand.glb`), shaded here: chrome tubes, cast clamps and wing
 * nuts, a threaded rod, nylon and rubber, wool felts. It reflects the same baked studio as the
 * cymbal, with the cymbal itself accounted for analytically: a disc that hides the sky from what
 * is below it and mirrors what is above it.
 */
export function createCymbalMount(
  envMap: THREE.Texture,
  stand: THREE.Object3D,
  shape: CymbalShape,
  fibreMap: THREE.Texture,
  wearMap: THREE.Texture
): CymbalMount {
  /** y of the underside of the cymbal at the mount, radius of the cymbal, studio gain */
  const uPlate = uniform(new THREE.Vector3(0, shape.radius, 1));
  const studioRadiance = createStudio(envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uPlate.z);

  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    // Vertex colour of `stand.glb`: r = part / 4, g = occlusion
    const data = attribute('color', 'vec4');
    const part = data.x.mul(4.0);
    const is = (id: number): FloatNode => step(id - 0.5, part).mul(step(part, id + 0.5));
    const isFelt = is(FELT);
    const isNylon = is(NYLON);
    const isThread = is(THREAD);
    const isCast = is(CAST);
    const occlusion = clamp(data.y, 0.0, 1.0).toVar();

    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const N = normalize(normalWorld).toVar();
    const R = reflect(V.negate(), N).toVar();
    const noV = clamp(dot(N, V), 0.001, 1.0).toVar();

    // The cymbal is a disc overhead for everything below it: it hides the studio from rays that
    // go up, and from most of the sky a matt surface would gather
    const depth = max(uPlate.x.sub(positionWorld.y), float(0.0)).toVar();
    const below = step(1e-4, depth);
    const reach = depth.mul(length(R.xz)).div(max(R.y, float(1e-3)));
    const hidden = below.mul(step(0.0, R.y)).mul(step(reach, uPlate.y));
    const covered = uPlate.y.mul(uPlate.y).div(uPlate.y.mul(uPlate.y).add(depth.mul(depth)));
    // The disc takes its share out of what comes from above; what the floor sends up still arrives
    const skylight = below
      .mul(covered)
      .mul(0.8)
      .mul(clamp(N.y.mul(0.5).add(0.5), 0.0, 1.0))
      .oneMinus()
      .mul(occlusion);
    // Rays that meet the cymbal, from below or from above, carry on mirrored and tinted bronze
    const bounced = max(hidden, below.oneMinus().mul(step(R.y, 0.0)));
    const seen = mix(R, vec3(R.x, R.y.negate(), R.z), bounced);
    // The panorama was taken at cymbal height. Project rays back onto a studio
    // cylinder at the mean radius of the vertical cards before sampling it.
    const parallax = positionWorld.mul(length(seen.xz)).div(1.75);
    const studioRay = normalize(seen.add(parallax)).toVar();
    const tint = mix(vec3(1.0), vec3(0.8, 0.64, 0.4), bounced).mul(occlusion.mul(0.75).add(0.25));
    const sky = studioIrradiance(N).mul(uPlate.z).mul(skylight);

    // Polished chrome, the duller thread, and die-cast parts with a satin skin. A thin tube turns
    // its whole normal within a few pixels: widen the reflection by as much, or its highlight
    // breaks into a dotted line
    const curve = min(length(fwidth(N)), float(1.0));
    // Fine handling scratches on the cast ears soften the otherwise continuous
    // reflections. Use a much smaller part of the swatch on the nut than on the disc.
    const local = positionWorld.sub(vec3(0, uPlate.x, 0));
    const pad = local.xy.add(local.z.mul(0.41)).div(0.076).add(0.5);
    const marks = texture(wearMap, pad).rgb.mul(isCast).mul(below.oneMinus());
    const polish = mix(mix(float(0.065), float(0.135), isCast), float(0.21), isThread)
      .add(marks.r.mul(0.27))
      .add(marks.b.mul(0.32))
      .toVar();
    const f0 = mix(vec3(0.56, 0.56, 0.57), vec3(0.6, 0.6, 0.62), max(isCast, isThread));
    const metal = studio(studioRay, curve.mul(0.34).add(polish))
      .mul(tint)
      .mul(marks.g.mul(0.62).oneMinus())
      .mul(envBrdf(f0, polish.mul(1.6), noV))
      .add(sky.mul(isCast).mul(0.045));

    // Wool felt: matt, mottled by its fibres, and paler at the rim where they stand up into the light
    // The wool follows the two washers as the bell height changes. Triplanar sampling
    // keeps fibres the same size across the face and the die-cut edge.
    const cell = local.div(0.04);
    const grain = dot(
      vec3(texture(fibreMap, cell.zy).r, texture(fibreMap, cell.xz).r, texture(fibreMap, cell.xy).r),
      N.mul(N)
    ).toVar();
    const fuzz = noV.oneMinus().pow(3.0).mul(0.16);
    const felt = vec3(0.105, 0.096, 0.087).add(fuzz).mul(grain.mul(1.65).add(0.22)).mul(sky);

    const nylon = vec3(0.025)
      .mul(sky)
      .add(
        studio(studioRay, float(0.25))
          .mul(tint)
          .mul(envBrdf(vec3(0.04), float(0.5), noV))
      );

    return mix(mix(metal, felt, isFelt), nylon, isNylon);
  })();

  const group = new THREE.Group();
  const pieces: Record<'top' | 'seat' | 'base', THREE.Object3D | null> = {
    top: null,
    seat: null,
    base: null,
  };
  for (const name of ['top', 'seat', 'base'] as const) {
    const piece = stand.getObjectByName(name) ?? null;
    pieces[name] = piece;
    if (!piece) continue;
    piece.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.material = material;
      if (!child.geometry.getAttribute('color')) {
        console.warn(
          `[mount] stand.glb: "${child.name}" has no vertex colour, so no parts or occlusion`
        );
      }
    });
    group.add(piece);
  }
  pieces.base?.position.set(0, -FLOOR_DEPTH, 0);

  const setShape = (next: CymbalShape): void => {
    // The felts rest where their rim meets the cymbal, so neither shows a gap on a sloped bell
    const rim = Math.min(FELT_RADIUS, next.radius);
    const half = next.thickness(rim) / 2;
    const seat = Math.min(next.height(rim), next.height(next.holeRadius));
    pieces.top?.position.set(0, seat + half, 0);
    pieces.seat?.position.set(0, seat - half, 0);
    uPlate.value.x = seat - half;
    uPlate.value.y = next.radius;
  };
  setShape(shape);

  return {
    group,
    setShape,
    setGain(studioGain) {
      uPlate.value.z = studioGain;
    },
    dispose() {
      group.clear();
      material.dispose();
    },
  };
}
