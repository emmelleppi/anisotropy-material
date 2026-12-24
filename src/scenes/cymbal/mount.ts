import type { FloatNode, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import { animatedPositionNode } from '@backends/three-webgpu/tsl/motionNodes';
import { HOLE_RADIUS } from '@configurator/catalog';
import type { CymbalShape } from '@configurator/profile';
import type { SurfaceParams } from '@configurator/surface';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cross,
  dot,
  Fn,
  float,
  fwidth,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  normalWorld,
  positionGeometry,
  positionWorld,
  reflect,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FELT_RADIUS, FLOOR_DEPTH, studioIrradiance } from './studio';

/** Part IDs packed into COLOR_0 in `scripts/assets/build_stand.py`. */
const FELT = 1;
const NYLON = 2;
const THREAD = 3;
const CAST = 4;
const RUBBER = 5;

export interface CymbalMount {
  group: THREE.Group;
  /** Slides the hardware to the mounting hole of a new shape. */
  setShape(shape: CymbalShape): void;
  setSurface(surface: SurfaceParams): void;
  setTilt(rotation: THREE.Quaternion): void;
  setGain(studioGain: number): void;
  dispose(): void;
}

/**
 * The steelwork stays fixed. The felt conforms to the bell and the metal reflects
 * the moving cymbal and the same prefiltered studio as the instrument.
 */
export function createCymbalMount(
  envMap: THREE.Texture,
  stand: THREE.Group,
  shape: CymbalShape,
  fibreMap: THREE.Texture,
  finishMap: THREE.Texture
): CymbalMount {
  /** Height of the pivot, outer radius, studio gain. */
  const uPlate = uniform(new THREE.Vector3(0, shape.radius, 1));
  // Drop from pivot to felt edge, to bell shoulder and to rim; bell radius.
  const uProfile = uniform(new THREE.Vector4());
  const uMetal = uniform(new THREE.Vector3());
  const uScatter = uniform(new THREE.Vector2());
  const axis = uniform(new THREE.Vector3(0, 1, 0));
  const previousAxis = uniform(new THREE.Vector3(0, 1, 0));
  const studioRadiance = createStudio(envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uPlate.z);

  const material = new THREE.MeshBasicNodeMaterial();
  // R = part / 5, G = baked visibility, B = compression towards the bell.
  const data = attribute('color', 'vec4');
  const fitFelt = (up: Vec3Node) => {
    // gltfpack quantises positions in a uniformly scaled, translated mesh.
    const p = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
    const scale = length(modelWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz).max(1e-8);
    const sag = dot(p.xz, p.xz)
      .sub(HOLE_RADIUS ** 2)
      .max(0)
      .div(FELT_RADIUS ** 2 - HOLE_RADIUS ** 2)
      .mul(uProfile.x);
    const offset = dot(p.xz, up.xz).add(sag).negate().div(up.y.max(0.9));
    return positionGeometry.add(vec3(0, offset.mul(data.b).div(scale), 0));
  };
  material.positionNode = animatedPositionNode(fitFelt(axis), fitFelt(previousAxis));

  material.colorNode = Fn(() => {
    const part = data.x.mul(5.0);
    const is = (id: number): FloatNode => step(id - 0.5, part).mul(step(part, id + 0.5));
    const isFelt = is(FELT);
    const isNylon = is(NYLON);
    const isThread = is(THREAD);
    const isCast = is(CAST);
    const isRubber = is(RUBBER);
    const occlusion = clamp(data.y, 0.0, 1.0).toVar();

    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const local = positionWorld.sub(vec3(0, uPlate.x, 0)).toVar();
    const baseN = normalize(normalWorld).toVar();
    // Tiled projections in metres. Only the drawn tubes have a strong axial grain.
    const blade = is(0).mul(step(positionWorld.y, 0.06 - FLOOR_DEPTH));
    const tube = is(0).sub(blade).mul(step(0.029, local.y.negate()));
    // Keep the grain on the moving upper tube. The transition sits inside
    // the joint where the nylon bushing covers the two tubes.
    const upper = step(0.626 - FLOOR_DEPTH, positionWorld.y);
    const cell = vec3(local.x, mix(positionWorld.y, local.y, upper), local.z).div(0.024);
    const finish = mix(
      texture(finishMap, cell.xy.add(cell.z.mul(vec2(0.2, 0.53)))).rgb,
      texture(finishMap, cell.zy.add(cell.x.mul(vec2(0.25, 0.6)))).rgb,
      baseN.x.mul(baseN.x)
    )
      .sub(0.5)
      .toVar();
    const across = cross(vec3(0, 1, 0), baseN);
    const castGrain = finish.b.mul(mix(float(0.034), float(0.105), isCast));
    const N = normalize(
      baseN
        .add(across.mul(finish.r.mul(tube).mul(0.089)))
        .add(vec3(castGrain, finish.g.mul(0.025), castGrain.negate()).mul(isFelt.oneMinus()))
    ).toVar();
    const R = reflect(V.negate(), N).toVar();
    const noV = clamp(dot(N, V), 0.001, 1.0).toVar();

    // Angular silhouette as seen from the stem. The raised bell shoulder can
    // screen the room even for rays that pass above the outer edge.
    const depth = dot(local, axis).negate().toVar();
    const below = step(0, depth);
    const axial = dot(R, axis).toVar();
    const lateral = length(R.sub(axis.mul(axial))).toVar();
    const rim = axial.mul(uPlate.y).sub(lateral.mul(depth.sub(uProfile.z)));
    const shoulder = axial.mul(uProfile.w).sub(lateral.mul(depth.sub(uProfile.y)));
    const width = uPlate.y.add(abs(depth)).mul(0.09);
    const span = max(uProfile.w.add(abs(depth)), float(0.005)).mul(0.1);
    const rimHit = smoothstep(width.negate(), width, rim);
    const cupHit = smoothstep(span.negate(), span, shoulder).mul(step(0.001, uProfile.w));
    const fromUnder = max(rimHit, cupHit);
    const fromAbove = max(rimHit.oneMinus(), cupHit.oneMinus().mul(step(0.001, uProfile.w)));
    const bounced = mix(fromAbove, fromUnder, below).toVar();
    const distance = depth.sub(uProfile.z).max(0);
    const covered = uPlate.y.mul(uPlate.y).div(uPlate.y.mul(uPlate.y).add(distance.mul(distance)));
    const skylight = below
      .mul(covered)
      .mul(0.8)
      .mul(clamp(N.y.mul(0.5).add(0.5), 0.0, 1.0))
      .oneMinus()
      .mul(occlusion);
    const sky = studioIrradiance(N)
      .mul(uPlate.z)
      .mul(skylight)
      .add(uMetal.rgb.mul(below.mul(covered).mul(occlusion).mul(uPlate.z).mul(0.085)))
      .toVar();

    // Avoid sparkling on narrow tubes. Measure curvature before the fine
    // scratches and broaden the lobe across the polishing direction.
    const curve = min(length(fwidth(baseN)), float(1.0));
    const polish = float(0.105)
      .add(isCast.mul(0.105))
      .add(isThread.mul(0.19))
      .add(tube.mul(0.036))
      .add(blade.mul(0.092))
      .add(finish.g.mul(0.087))
      .add(abs(finish.r).mul(0.095))
      .max(0.065)
      .toVar();
    const blur = polish.add(curve.mul(0.39)).add(isRubber.mul(0.56)).add(isNylon.mul(0.21));
    const project = (ray: Vec3Node) => normalize(ray.add(positionWorld.mul(length(ray.xz).div(1.75))));
    // Two taps across the tube broaden the strip lights horizontally, leaving
    // their vertical falloff intact. Elsewhere both taps share the same ray.
    const spread = cross(vec3(0, 1, 0), R).mul(tube.mul(0.085));
    const direct = studio(project(R.add(spread)), blur)
      .add(studio(project(R.sub(spread)), blur))
      .mul(0.5);
    const reflected = project(reflect(R, axis));
    const indirect = studio(reflected, blur.add(mix(uScatter.x, uScatter.y, below)))
      .mul(uMetal)
      .mul(0.74);
    const light = mix(direct, indirect, bounced).mul(occlusion.mul(0.89).add(0.11)).toVar();
    const f0 = mix(vec3(0.57, 0.58, 0.6), vec3(0.48, 0.49, 0.5), max(isCast, isThread));
    const metal = light
      .mul(envBrdf(f0, polish.mul(1.35), noV))
      .add(sky.mul(isCast.mul(0.048).add(0.012)));

    // Wool felt: matt, mottled by its fibres, and paler at the rim where they stand up into the light
    // The wool follows the two washers as the bell height changes. Triplanar sampling
    // keeps fibres the same size across the face and the die-cut edge.
    const fibre = local.div(0.032);
    const grain = dot(
      vec3(texture(fibreMap, fibre.zy).r, texture(fibreMap, fibre.xz).r, texture(fibreMap, fibre.xy).r),
      N.mul(N)
    ).toVar();
    const fuzz = noV.oneMinus().pow(2.4).mul(grain.mul(0.32).add(0.08));
    const washer = smoothstep(0.009, 0.014, length(local.xz)).mul(0.58).add(0.42);
    const felt = vec3(0.077, 0.073, 0.07)
      .add(fuzz)
      .mul(grain.mul(1.95).add(0.12))
      .mul(sky)
      .mul(washer)
      .mul(data.b.mul(0.46).oneMinus());

    const plastic = sky
      .mul(mix(float(0.023), float(0.033), isRubber))
      .add(light.mul(envBrdf(vec3(0.038), mix(float(0.43), float(0.79), isRubber), noV)))
      .mul(finish.b.mul(0.38).add(1));
    return mix(mix(metal, felt, isFelt), plastic, max(isNylon, isRubber));
  })();

  // Keep the hierarchy intact: the GLB loader owns and disposes its geometries.
  const originals = new Map<THREE.Mesh, THREE.Mesh['material']>();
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
      originals.set(child, child.material);
      child.material = material;
      if (!child.geometry.getAttribute('color')) {
        console.warn(
          `[mount] stand.glb: "${child.name}" has no vertex colour, so no parts or occlusion`
        );
      }
    });
  }
  pieces.base?.position.set(0, -FLOOR_DEPTH, 0);

  const setShape = (next: CymbalShape): void => {
    const half = next.thickness(next.holeRadius) / 2;
    const seat = next.height(next.holeRadius);
    pieces.top?.position.set(0, seat + half, 0);
    pieces.seat?.position.set(0, seat - half, 0);
    uPlate.value.x = seat;
    uPlate.value.y = next.radius;
    uProfile.value.set(
      seat - next.height(FELT_RADIUS),
      seat - next.height(Math.max(next.holeRadius, next.bellRadius)),
      seat - next.height(next.radius),
      next.bellRadius
    );
  };
  setShape(shape);

  return {
    group: stand,
    setShape,
    setSurface(surface) {
      const worked = (surface.alphaGroove + surface.alphaRadial) * 0.5;
      uMetal.value.set(...surface.f0);
      uScatter.value.set(
        surface.rawBell || !surface.top.lathed ? surface.alphaRaw : worked,
        surface.rawBell || !surface.bottom.lathed ? surface.alphaRaw : worked
      );
    },
    setTilt(rotation) {
      previousAxis.value.copy(axis.value);
      axis.value.set(0, 1, 0).applyQuaternion(rotation);
    },
    setGain(studioGain) {
      uPlate.value.z = studioGain;
    },
    dispose() {
      for (const [mesh, original] of originals) mesh.material = original;
      originals.clear();
      material.dispose();
    },
  };
}
