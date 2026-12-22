import type { FloatNode, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import type { CymbalShape } from '@configurator/profile';
import {
  attribute,
  cameraPosition,
  clamp,
  dot,
  Fn,
  float,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalize,
  normalWorld,
  positionLocal,
  positionWorld,
  reflect,
  sin,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FELT_RADIUS, FLOOR_DEPTH } from './studio';

/** Values of the `_PART` vertex attribute of `stand.glb`, see `scripts/assets/build_stand.py` */
const FELT = 1;
const NYLON = 2;
const THREAD = 3;
const CAST = 4;
/** Pitch of an M8 thread, in metres */
const THREAD_PITCH = 0.00125;
/**
 * Matt parts gather little from a dark room with a few narrow lamps: exposed for the highlights
 * of the bronze, a white felt would come out charcoal. A photographer would bounce some fill onto
 * the hardware; this is that card.
 */
const MATT_FILL = 3;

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
  shape: CymbalShape
): CymbalMount {
  /** y of the underside of the cymbal at the mount, radius of the cymbal, studio gain */
  const uPlate = uniform(new THREE.Vector3(0, shape.radius, 1));
  const studioRadiance = createStudio(envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uPlate.z);

  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    const part = attribute('part', 'float');
    const is = (id: number): FloatNode => step(id - 0.5, part).mul(step(part, id + 0.5));
    const isFelt = is(FELT);
    const isNylon = is(NYLON);
    const isThread = is(THREAD);
    const isCast = is(CAST);
    const occlusion = clamp(attribute('occlusion', 'float'), 0.0, 1.0).toVar();

    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const smoothN = normalize(normalWorld).toVar();
    // Thread: a helix too fine to model, drawn as ridges while the pixel can still tell them apart
    const turn = positionLocal.y.div(THREAD_PITCH);
    const resolved = smoothstep(0.15, 0.45, fwidth(turn)).oneMinus();
    const ridge = sin(turn.mul(Math.PI * 2))
      .mul(0.75)
      .mul(resolved)
      .mul(isThread);
    const N = normalize(smoothN.add(vec3(0.0, 1.0, 0.0).mul(ridge))).toVar();
    const R = reflect(V.negate(), N).toVar();
    const noV = clamp(dot(N, V), 0.001, 1.0).toVar();

    // The cymbal is a disc overhead for everything below it: it hides the studio from rays that
    // go up, and from most of the sky a matt surface would gather
    const depth = max(uPlate.x.sub(positionWorld.y), float(0.0)).toVar();
    const below = step(1e-4, depth);
    const reach = depth.mul(length(R.xz)).div(max(R.y, float(1e-3)));
    const hidden = below.mul(step(0.0, R.y)).mul(step(reach, uPlate.y));
    const covered = uPlate.y.mul(uPlate.y).div(uPlate.y.mul(uPlate.y).add(depth.mul(depth)));
    const skylight = below.mul(covered).mul(0.8).oneMinus().mul(occlusion);
    // Rays that meet the cymbal, from below or from above, carry on mirrored and tinted bronze
    const bounced = max(hidden, below.oneMinus().mul(step(R.y, 0.0)));
    const seen = mix(R, vec3(R.x, R.y.negate(), R.z), bounced);
    const tint = mix(vec3(1.0), vec3(0.8, 0.64, 0.4), bounced).mul(occlusion.mul(0.75).add(0.25));
    const sky = studio(mix(N, vec3(0.0, 1.0, 0.0), 0.5), float(1.2))
      .mul(skylight)
      .mul(MATT_FILL);

    // Polished chrome, the duller thread, and die-cast parts with a satin skin. A thin tube turns
    // its whole normal within a few pixels: widen the reflection by as much, or its highlight
    // breaks into a dotted line
    const curve = min(length(fwidth(smoothN)), float(1.0));
    const polish = mix(mix(float(0.1), float(0.45), isCast), float(0.22), isThread);
    const f0 = mix(vec3(0.56, 0.56, 0.57), vec3(0.6, 0.6, 0.62), max(isCast, isThread));
    const metal = studio(seen, curve.mul(0.7).add(polish))
      .mul(tint)
      .mul(envBrdf(f0, polish.mul(1.6), noV))
      // The rough skin of a casting also scatters some of the fill
      .add(sky.mul(isCast).mul(0.1));

    // Wool felt: matt, mottled by its fibres, and paler at the rim where they stand up into the light
    const cell = positionWorld.mul(900.0);
    const grain = fract(sin(dot(cell.xz.add(cell.y.mul(1.7)), vec2(127.1, 311.7))).mul(43758.5453));
    const clump = sin(positionWorld.x.mul(520.0)).mul(
      sin(positionWorld.z.mul(470.0).add(positionWorld.y.mul(610.0)))
    );
    const fuzz = noV.oneMinus().pow(3.0).mul(0.6);
    const felt = vec3(0.66, 0.64, 0.6)
      .mul(grain.mul(0.16).add(clump.mul(0.05)).add(0.84))
      .mul(fuzz.add(1.0))
      .mul(sky);

    const nylon = vec3(0.025)
      .mul(sky)
      .add(
        studio(seen, float(0.25))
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
      // GLTFLoader keeps custom attributes under their lower-cased glTF names
      for (const [from, to] of [
        ['_part', 'part'],
        ['_ao', 'occlusion'],
      ] as const) {
        const source = child.geometry.getAttribute(from);
        if (source) child.geometry.setAttribute(to, source);
        else console.warn(`[mount] stand.glb: "${child.name}" has no ${from} attribute`);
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
