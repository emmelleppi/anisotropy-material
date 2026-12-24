import type { FloatNode, Vec2Node, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import { animatedPositionNode } from '@backends/three-webgpu/tsl/motionNodes';
import { HOLE_RADIUS } from '@configurator/catalog';
import type { FaceSurface, SurfaceParams } from '@configurator/surface';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  exp2,
  Fn,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  normalLocal,
  positionGeometry,
  positionLocal,
  positionWorld,
  reflect,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FELT_RADIUS, studioIrradiance } from './studio';

const TWO_PI = Math.PI * 2;
/** Grooves along the width of `lathe.png` */
const LATHE_GROOVES = 1024;
/** Width of one of four contact patches in the Baku atlas, in metres. */
const PRINT_WIDTH = 0.0384;
/** RMS slope of the plate undulation at strength 1; the map stores slope / 3σ */
const UNDULATION_SLOPE = 0.03 * 3;
/** Hammer depth, in metres, at which the plate is as uneven as it gets */
const FULL_HAMMER_DEPTH = 0.0004;

export interface CymbalMaterialOptions {
  /** Height map from `HammerBake` */
  hammerMap: THREE.Texture;
  /** One texel of the height map in UV units */
  hammerTexel: number;
  /** `lathe.png`: one row of lathing, tiling along U (see `scripts/assets/bake_surface_maps.py`) */
  latheMap: THREE.Texture;
  /** `metal-detail.png`: plate undulation slopes and grunge */
  detailMap: THREE.Texture;
  printMap: THREE.Texture;
  wearMap: THREE.Texture;
  /** `studio-env.png`: the prefiltered studio the metal reflects */
  envMap: THREE.Texture;
}

export interface CymbalMaterial {
  material: THREE.MeshBasicNodeMaterial;
  /** Updates uniforms only: no recompilation */
  setSurface(surface: SurfaceParams, seed: number): void;
  /** `radius` and `bellRadius` in metres, `hammerDepth` in metres at relative depth 1 */
  setDimensions(radius: number, bellRadius: number, hammerDepth: number): void;
  setBend(bend: Float32Array): void;
  /**
   * `studioGain` scales every light; `hammerRelief` exaggerates hammer-mark slopes (1 = physical);
   * `tonalBands` is the contrast between neighbouring rings of the lathing (0 = even);
   * `undulation` is how uneven hammering leaves the plate (0 = a perfect cone)
   */
  setLook(studioGain: number, hammerRelief: number, tonalBands: number, undulation: number): void;
}

/**
 * Reflection-vector offsets across the grooves, in units of the radial alpha, with the weights of
 * the 1D GGX slope distribution 1 / (1 + u²)^1.5 they stand for.
 */
const TAP_OFFSETS = [0, 0.2, -0.2, 0.45, -0.45, 0.8, -0.8, 1.3, -1.3, 2.0, -2.0, 3.2, -3.2] as const;
const TAP_SPANS = [0.2, 0.22, 0.22, 0.3, 0.3, 0.4, 0.4, 0.6, 0.6, 0.9, 0.9, 1.5, 1.5] as const;
const TAP_WEIGHTS = (() => {
  const raw = TAP_OFFSETS.map((u, i) => TAP_SPANS[i]! / (1 + u * u) ** 1.5);
  const sum = raw.reduce((acc, w) => acc + w, 0);
  return raw.map((w) => w / sum);
})();

const saturate = (x: FloatNode): FloatNode => clamp(x, 0.0, 1.0);

function hash21(p: Vec2Node): FloatNode {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
}

/** Single-octave value noise in 0..1. */
function valueNoise(p: Vec2Node): FloatNode {
  const i = floor(p);
  const f = fract(p);
  const w = f.mul(f).mul(f.mul(-2.0).add(3.0));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1.0, 0.0)));
  const c = hash21(i.add(vec2(0.0, 1.0)));
  const d = hash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

const faceVector = (f: FaceSurface): [number, number, number, number] => [
  f.pitch,
  f.slope,
  f.wavePitch,
  f.waveSlope,
];

/**
 * Worked bronze, built from how a cymbal is made rather than from surface textures:
 * - hammer marks perturb the normal through the baked height map
 * - lathing follows a baked row of grooves: seen up close it tilts the normal, and once
 *   it falls below a pixel its slope variance widens the radial GGX lobe instead, so it never aliases
 * - whatever the lathe did not reach (unlathed zones, bottoms of deep dimples) keeps the dark oxide scale
 * - the anisotropic lobe is integrated with several taps across the grooves into a studio rendered
 *   in Blender and prefiltered offline
 *
 * The mesh must be a solid of revolution around +Y with top-down planar UVs (see `geometry.ts`).
 */
export function createCymbalMaterial(options: CymbalMaterialOptions): CymbalMaterial {
  const uF0 = uniform(new THREE.Vector3(0.9, 0.74, 0.52));
  /** groove alpha, radial alpha, raw alpha, patina */
  const uRoughness = uniform(new THREE.Vector4(0.14, 0.36, 0.6, 0));
  /** pitch, slope, wave pitch, wave slope */
  const uTopGrooves = uniform(new THREE.Vector4(0.0008, 0.2, 0.005, 0.03));
  const uBottomGrooves = uniform(new THREE.Vector4(0.0008, 0.2, 0.005, 0.03));
  /** lathed, coverage index, skip depth, raw bell */
  const uTopLathe = uniform(new THREE.Vector4(1, 0, 0.0004, 0));
  const uBottomLathe = uniform(new THREE.Vector4(1, 0, 0.0004, 0));
  /** radius, bell radius, hammer depth */
  const uDimensions = uniform(new THREE.Vector3(0.23, 0.05, 0.0002));
  const uWearRotation = uniform(new THREE.Vector2(1, 0));

  /** studio gain, hammer relief, tonal band strength, plate undulation */
  const uLook = uniform(new THREE.Vector4(1, 1, 1, 1));

  const studioRadiance = createStudio(options.envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uLook.x);
  const hammerMap = options.hammerMap;
  const latheMap = options.latheMap;
  const detailMap = options.detailMap;
  const texel = options.hammerTexel * 1.5;

  const material = new THREE.MeshBasicNodeMaterial();
  const bend = uniform(new THREE.Vector4(0, 0, 0, 0));
  const previousBend = uniform(new THREE.Vector4(0, 0, 0, 0));
  const basis = attribute('bendBasis', 'vec4');
  const height = dot(basis, bend);
  material.positionNode = animatedPositionNode(
    positionGeometry.add(vec3(0, height, 0)),
    positionGeometry.add(vec3(0, dot(basis, previousBend), 0))
  );

  // Differentiate q² (a cos mθ + b sin mθ) in polar coordinates at each
  // vertex. The inverse-transpose shear also works on the rounded rim.
  const slope = varying(
    Fn(() => {
      const r = length(positionGeometry.xz).max(1e-5).toVar();
      const radial = positionGeometry.xz.div(r).toVar();
      const span = r.sub(max(uDimensions.y, HOLE_RADIUS)).max(1e-5);
      const radialSlope = height.mul(2).div(span);
      const angularSlope = dot(basis.yxwz.mul(vec4(-2, 2, -3, 3)), bend).div(r);
      return radial.mul(radialSlope).add(vec2(radial.y.negate(), radial.x).mul(angularSlope));
    })()
  );

  material.colorNode = Fn(() => {
    const p = positionLocal;
    const geoN = normalize(normalLocal.sub(vec3(slope.x, 0, slope.y).mul(normalLocal.y))).toVar();
    const radius = uDimensions.x;
    const r = max(length(p.xz), float(1e-5)).toVar();
    // Direction of the grooves (around the axis) and across them (along the profile)
    const around = vec3(p.z.negate(), p.x.mul(slope.y).sub(p.z.mul(slope.x)), p.x)
      .div(r)
      .toVar();
    const across = cross(around, geoN).toVar();

    const isTop = step(0.0, geoN.y);
    const grooves = mix(uBottomGrooves, uTopGrooves, isTop).toVar();
    const lathe = mix(uBottomLathe, uTopLathe, isTop).toVar();

    // --- Hammer marks: height map → slope. A dimple on top is a bump underneath, hence geoN.y
    const mapUv = uv();
    const depthHere = texture(hammerMap, mapUv).r.mul(uDimensions.z).toVar();
    const dU = texture(hammerMap, mapUv.add(vec2(texel, 0.0))).r.sub(
      texture(hammerMap, mapUv.sub(vec2(texel, 0.0))).r
    );
    const dV = texture(hammerMap, mapUv.add(vec2(0.0, texel))).r.sub(
      texture(hammerMap, mapUv.sub(vec2(0.0, texel))).r
    );
    const slopeScale = uDimensions.z.mul(uLook.y).div(radius.mul(4.0 * texel));
    // Hammering never leaves the plate a perfect cone: between the marks it undulates over a few
    // centimetres. Barely a degree or two, but it is what breaks the edges of the radial streaks
    const detail = texture(detailMap, mapUv).toVar();
    // Both faces share the large-scale deformation. Abrasion and handling are
    // independent: turn the underside coordinates and never tile the disc.
    const handled = vec2(
      p.x.mul(uWearRotation.x).sub(p.z.mul(uWearRotation.y)),
      p.x.mul(uWearRotation.y).add(p.z.mul(uWearRotation.x))
    ).toVar();
    const turned = handled.mul(vec2(0.5, -0.5)).div(radius).add(0.5);
    const faceUv = mix(vec2(turned.y, turned.x.oneMinus()), turned, isTop);
    const damage = texture(options.wearMap, faceUv).toVar();
    const scratch = damage.r;
    const inclusion = damage.g;
    const wipe = damage.b;
    const contact = (centre: Vec2Node, col: number, row: number): FloatNode => {
      const local = handled.sub(centre).div(PRINT_WIDTH);
      const patch = clamp(local, -0.49, 0.49)
        .add(vec2(col + 0.5, row + 0.5))
        .mul(0.5);
      const border = max(abs(local.x), abs(local.y));
      return texture(options.printMap, patch).r.mul(smoothstep(0.44, 0.49, border).oneMinus());
    };
    // Thumb and fingers grip opposite sides of the rim. Smudges near the bell
    // come from tightening the wing nut. Keep them life-size for every diameter.
    const grip = radius.sub(0.014);
    const thumb = contact(vec2(0.68, 0.733).mul(grip), 0, 0);
    const fingers = contact(vec2(-0.88, 0.475).mul(grip), 1, 0);
    const smudge = contact(vec2(-0.69, 0.724).mul(uDimensions.y.max(0.04)), 0, 1);
    const back = contact(vec2(0.656, 0.754).mul(grip), 1, 1);
    const oil = mix(back, thumb.add(fingers).add(smudge.mul(0.78)), isTop)
      .mul(wipe.oneMinus())
      .mul(0.84)
      .toVar();
    // The bell is a small stiff dome, spun true on the lathe: it stays smooth
    const offBell = smoothstep(uDimensions.y.mul(0.9), uDimensions.y.mul(1.4).add(1e-4), r);
    const uneven = saturate(uDimensions.z.div(FULL_HAMMER_DEPTH))
      .mul(0.7)
      .add(0.3)
      .mul(offBell.mul(0.85).add(0.15));
    const undulation = detail.rg.mul(2.0).sub(1.0).mul(uneven).mul(uLook.w).mul(UNDULATION_SLOPE);
    // The map holds depth, so the surface height falls where it rises
    const hammerSlope = vec3(
      dU.negate().mul(slopeScale).add(undulation.x),
      0.0,
      dV.mul(slopeScale).add(undulation.y)
    );

    // --- Where the lathe cut: per-face style, coverage, raw bell, and dimples too deep to reach
    const rn = r.div(radius);
    const edgeBand = smoothstep(0.58, 0.585, rn);
    const stripes = smoothstep(0.24, 0.26, abs(fract(rn.mul(4.0).add(0.25)).sub(0.5)));
    const coverage = mix(mix(float(1.0), edgeBand, step(0.5, lathe.y)), stripes, step(1.5, lathe.y));
    const onBell = smoothstep(uDimensions.y.mul(0.97), uDimensions.y.mul(1.03), r).oneMinus();
    const bellRaw = lathe.w.mul(isTop).mul(onBell);
    const reached = smoothstep(lathe.z.mul(0.7), lathe.z.mul(1.9).add(1e-6), depthHere).oneMinus();
    const lathed = lathe.x.mul(coverage).mul(bellRaw.oneMinus()).mul(reached).toVar();
    // Short of that depth the tool only skims the bottom of a dimple and leaves a film of oxide:
    // the dark core of each hammer mark on a lightly lathed cymbal
    const pit = smoothstep(lathe.z.mul(0.25), lathe.z.mul(0.75).add(1e-6), depthHere)
      .mul(lathed)
      .toVar();

    // --- Lathing, uneven like a hand-fed tool. Drawn as rings rather than as the one spiral it
    // really is: the pitch of a spiral this fine cannot be told apart, and its phase made the
    // broad wave zigzag across narrow highlights
    const pixel = fwidth(r);
    const resolved = (pitch: FloatNode): FloatNode =>
      smoothstep(0.04, 0.14, pixel.div(pitch)).oneMinus();

    // Tonal grooves, read from a baked row of lathing: scalloped cuts whose pitch and depth
    // change from one turn to the next. Its mips average them out correctly at a distance
    // A single irregular feed covers even the finest cut on a 24-inch ride.
    const turns = r.div(grooves.x.mul(LATHE_GROOVES)).add(isTop.oneMinus().mul(0.093));
    const cut = texture(latheMap, vec2(turns, 0.5)).toVar();
    // Occasional wider passes interrupt the fine feed. The same filtered row at a
    // different scale keeps their contribution stable at grazing angles.
    const pass = texture(latheMap, vec2(turns.mul(0.39).add(0.21), 0.5)).g;
    const fineVisible = resolved(grooves.x);
    const fineSlope = cut.r.mul(2.0).sub(1.0).mul(grooves.y).mul(fineVisible);
    // Slope variance of the scallops that the pixel can no longer resolve
    const fineHidden = grooves.y
      .mul(grooves.y)
      .mul(1 / 3)
      .mul(fineVisible.mul(fineVisible).oneMinus());

    // Broader wave of the tool feed, analytic
    const feed = valueNoise(vec2(r.mul(170.0), 0.5)).sub(0.5);
    const waveVisible = resolved(grooves.z);
    const waveBite = valueNoise(vec2(r.div(grooves.z).mul(0.8), 7.0))
      .mul(0.5)
      .add(0.6);
    const waveAmplitude = grooves.w.mul(waveBite);
    const waveSlope = waveAmplitude
      .mul(sin(r.div(grooves.z).add(feed.mul(0.7)).mul(TWO_PI)))
      .mul(waveVisible);
    const waveHidden = waveAmplitude
      .mul(waveAmplitude)
      .mul(0.5)
      .mul(waveVisible.mul(waveVisible).oneMinus());

    const grooveSlope = fineSlope.add(waveSlope).mul(lathed);
    const hiddenVariance = fineHidden.add(waveHidden).mul(lathed);

    // Tonal bands: where the tool bit deeper the ring is rougher and a little darker than its
    // neighbours. Unlike single grooves these read from any distance
    const bands = valueNoise(vec2(r.mul(70.0), 3.0))
      .sub(0.5)
      .mul(0.5)
      .add(cut.b.sub(0.5).mul(1.1))
      .mul(saturate(grooves.y.mul(6.0)))
      .mul(uLook.z)
      .toVar();
    // Deep grooves keep oxide and dirt in their valleys: thin dark rings
    const wear = valueNoise(handled.mul(387)).toVar();
    const grooveTone = mix(
      float(1.0),
      cut.g.mul(0.85).add(pass.mul(0.63)).sub(0.25).max(0.12),
      saturate(grooves.y.mul(6.0)).mul(uLook.z)
    ).toVar();
    // Scale survives in the deepest recesses as broken arcs, where the cutting edge
    // skips part of a turn. A clean finish removes much of this residue.
    const bite = depthHere.div(max(lathe.z, float(1e-5))).toVar();
    const residue = smoothstep(
      0.44,
      0.55,
      bite
        .min(0.48)
        .add(wear.sub(0.4).mul(0.14))
        .add(grooveTone.oneMinus().mul(0.37))
        .add(detail.b.sub(0.5).mul(0.09))
    )
      .mul(saturate(grooves.y.mul(5)))
      .mul(smoothstep(0.45, 0.85, rn).mul(0.65).add(0.35))
      .mul(lathed);

    // Occlusion the shape casts on itself: the bell wall over the bow next to it, the mounting
    // hole, and the hollow of the bell seen from below
    const bellR = max(uDimensions.y, float(1e-3));
    const hasBell = step(2e-3, uDimensions.y);
    const beside = exp2(max(r.sub(bellR), float(0.0)).div(bellR.mul(0.22)).negate());
    const inside = smoothstep(bellR.mul(0.7), bellR.mul(1.05), r).oneMinus();
    // The felt of the mount sits on the hole and shades a ring of metal around itself
    const gap = max(r.sub(FELT_RADIUS), float(0.0));
    // Tight contact at the compressed fibres, then the softer shadow of the stack.
    const hole = exp2(gap.div(0.006).negate());
    const contactShade = exp2(gap.div(0.0014).negate());
    // The top felt and nut screen the large silk on the left. Approximate their
    // projected silhouette with a soft disc extending away from the contact.
    const shadowUV = p.xz.sub(vec2(0.007, 0.009));
    const feltShadow = smoothstep(0.01, 0.03, length(shadowUV)).oneMinus().mul(isTop);
    const occlusion = float(1.0)
      .sub(beside.mul(onBell.oneMinus()).mul(isTop).mul(hasBell).mul(0.22))
      .sub(inside.mul(isTop.oneMinus()).mul(hasBell).mul(0.45))
      .mul(hole.mul(0.74).oneMinus())
      .mul(contactShade.mul(0.48).oneMinus())
      .mul(feltShadow.mul(0.55).oneMinus())
      .toVar();

    // --- Shading frame in world space
    const localN = normalize(geoN.sub(hammerSlope.mul(geoN.y)).sub(across.mul(grooveSlope)));
    const N = normalize(modelWorldMatrix.mul(vec4(localN, 0.0)).xyz).toVar();
    const aroundW = modelWorldMatrix.mul(vec4(around, 0.0)).xyz;
    const T = normalize(aroundW.sub(N.mul(dot(aroundW, N)))).toVar();
    const B = cross(N, T).toVar();
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const noV = clamp(dot(N, V), 0.001, 1.0).toVar();

    // Specular antialiasing (Kaplanyan 2016): detail normals varying inside a pixel widen the lobe.
    // Taken from the detail alone: derivatives of the interpolated mesh normal jump from one
    // triangle to the next, and that printed the mesh as a faint net inside narrow highlights
    const bump = hammerSlope.mul(geoN.y).add(across.mul(grooveSlope));
    const dNx = dFdx(bump);
    const dNy = dFdy(bump);
    const aaKernel = min(dot(dNx, dNx).add(dot(dNy, dNy)).mul(0.5), float(0.18));

    // --- Lathed metal
    const mottle = valueNoise(p.xz.mul(38.0))
      .mul(0.6)
      .add(valueNoise(p.xz.mul(150.0)).mul(0.4))
      .toVar();
    const tarnish = mix(
      vec3(1),
      vec3(0.85, 0.67, 0.51),
      smoothstep(0.38, 0.83, detail.b.mul(0.67).add(mottle.mul(0.33))).mul(
        uRoughness.w.mul(0.55).add(0.43)
      )
    ).mul(mix(float(1.0), mottle.mul(0.55).add(0.7), uRoughness.w));
    // Uneven oxidation and handling marks: faint on a new cymbal, plain on an aged one
    const grunge = detail.b
      .mul(uRoughness.w.mul(0.3).add(0.15))
      .add(wear.mul(0.16))
      .add(wipe.mul(0.48))
      .min(0.85)
      .toVar();
    // Thin oxide films in the compressed metal follow the whole footprint of a
    // blow, even where the next tool pass has cut away the scale at its centre.
    const burnish = saturate(depthHere.div(0.00018)).sqrt().mul(0.43);
    const f0 = uF0
      .mul(tarnish)
      .mul(grunge.oneMinus())
      .mul(grooveTone)
      .mul(mix(vec3(1), vec3(0.52, 0.34, 0.24), burnish))
      .mul(mix(vec3(1.0), vec3(0.5, 0.45, 0.4), pit.mul(0.7)))
      .mul(mix(vec3(1.0), vec3(0.18, 0.11, 0.08), residue));
    const bandRough = bands.mul(1.4).add(1.0).add(grunge.mul(1.5)).add(pit.mul(1.5));
    // Oil fills the fine cut across the grooves while diffusing its sharp
    // reflection along them. Freshly exposed metal scatters at a scratch.
    const scuff = oil.mul(0.32).add(wipe.mul(0.38)).add(scratch.mul(0.27));
    const alphaGroove = sqrt(
      saturate(uRoughness.x.mul(bandRough).add(scuff).pow(2).add(aaKernel))
    ).toVar();
    const alphaRadial = sqrt(
      saturate(
        uRoughness.y
          .mul(uRoughness.y)
          .add(hiddenVariance.mul(2.0))
          .mul(oil.mul(0.64).oneMinus())
          .add(aaKernel)
      )
    ).toVar();
    const panelBlur = alphaGroove.mul(1.1).add(0.015).toVar();
    let metalLight: Vec3Node = vec3(0.0);
    for (let i = 0; i < TAP_OFFSETS.length; i++) {
      const tapN = normalize(N.add(B.mul(alphaRadial.mul(TAP_OFFSETS[i]!))));
      // Each tap stands for a span of the lobe: blur the lights by that span, or a narrow light
      // shows up as one ghost per tap. The two widths are independent, so they add in quadrature
      const spanBlur = alphaRadial.mul(TAP_SPANS[i]! * 0.5);
      const tapBlur = sqrt(panelBlur.mul(panelBlur).add(spanBlur.mul(spanBlur)));
      metalLight = metalLight.add(studio(reflect(V.negate(), tapN), tapBlur).mul(TAP_WEIGHTS[i]!));
    }
    const metalRoughness = sqrt(alphaGroove.add(alphaRadial).mul(0.5));
    const metal = metalLight
      .mul(envBrdf(f0, metalRoughness, noV))
      .mul(bands.mul(-0.5).add(1.0))
      .mul(occlusion);

    // --- Oxide scale left by the oven: dark, rough, mottled brown to blue-black
    const scaleTone = valueNoise(p.xz.mul(11.0));
    const scaleAlbedo = mix(
      mix(vec3(0.075, 0.06, 0.05), vec3(0.19, 0.13, 0.08), mottle),
      vec3(0.07, 0.085, 0.1),
      scaleTone.mul(0.45)
    );
    const alphaRaw = sqrt(
      saturate(uRoughness.z.mul(uRoughness.z).mul(detail.b.mul(0.9).add(0.42)).add(aaKernel))
    );
    const scaleDiffuse = scaleAlbedo.mul(studioIrradiance(N)).mul(uLook.x).mul(wear.mul(0.7).add(0.7));
    const scaleSpecular = studio(reflect(V.negate(), N), alphaRaw.mul(1.1).add(0.015)).mul(
      envBrdf(uF0.mul(0.09).add(0.02), sqrt(alphaRaw), noV)
    );
    const scale = scaleDiffuse.add(scaleSpecular).mul(occlusion).mul(burnish.mul(0.56).oneMinus());

    const worked = mix(scale, metal, lathed);
    const exposed = studioIrradiance(N).mul(uF0).mul(uLook.x).mul(occlusion);
    return mix(worked, exposed, scratch.mul(0.71))
      .mul(inclusion.mul(0.94).oneMinus())
      .mul(mix(vec3(1), vec3(0.64, 0.54, 0.46), oil));
  })();

  return {
    material,
    setBend(values) {
      previousBend.value.copy(bend.value);
      bend.value.fromArray(values);
    },
    setSurface(surface, seed) {
      // Reproducible handling for shared links; consecutive blanks differ by the golden angle.
      const angle = (seed - 1) * Math.PI * (3 - Math.sqrt(5));
      uWearRotation.value.set(Math.cos(angle), Math.sin(angle));
      uF0.value.set(...surface.f0);
      uRoughness.value.set(surface.alphaGroove, surface.alphaRadial, surface.alphaRaw, surface.patina);
      uTopGrooves.value.set(...faceVector(surface.top));
      uBottomGrooves.value.set(...faceVector(surface.bottom));
      uTopLathe.value.set(
        surface.top.lathed ? 1 : 0,
        surface.top.coverage,
        surface.top.skipDepth,
        surface.rawBell ? 1 : 0
      );
      uBottomLathe.value.set(
        surface.bottom.lathed ? 1 : 0,
        surface.bottom.coverage,
        surface.bottom.skipDepth,
        0
      );
    },
    setDimensions(radius, bellRadius, hammerDepth) {
      uDimensions.value.set(radius, bellRadius, hammerDepth);
    },
    setLook(studioGain, hammerRelief, tonalBands, undulation) {
      uLook.value.set(studioGain, hammerRelief, tonalBands, undulation);
    },
  };
}
