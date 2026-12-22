import type { FloatNode, Vec2Node, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import type { FaceSurface, SurfaceParams } from '@configurator/surface';
import {
  abs,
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
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';

const TWO_PI = Math.PI * 2;
/** Grooves along the width of `lathe.png` */
const LATHE_GROOVES = 256;
/** Side of one tile of `metal-detail.png` on the cymbal, in metres */
const DETAIL_TILE = 0.31;
/** RMS slope of the plate undulation at strength 1; the map stores slope / 3σ */
const UNDULATION_SLOPE = 0.03 * 3;
/** Hammer depth, in metres, at which the plate is as uneven as it gets */
const FULL_HAMMER_DEPTH = 0.0004;

/** A rectangular softbox far from the cymbal, seen as a soft-edged window in direction space. */
export interface StudioPanel {
  /** Direction from the cymbal towards the centre of the panel */
  direction: readonly [number, number, number];
  /** Half extents as tangents of the half angles */
  halfWidth: number;
  halfHeight: number;
  /** Linear colour */
  color: number;
  intensity: number;
  /** 0 = evenly lit, 1 = bright in the middle and fading to nothing at its edges */
  core?: number;
  /** Extra softness of the panel edges, in tangent units */
  feather?: number;
}

export interface StudioLighting {
  panels: readonly StudioPanel[];
  /** Dim fill from the room, blended from floor to ceiling */
  ceiling: number;
  floor: number;
  ambientIntensity: number;
}

export interface CymbalMaterialOptions {
  /** Height map from `HammerBake` */
  hammerMap: THREE.Texture;
  /** One texel of the height map in UV units */
  hammerTexel: number;
  /** `lathe.png`: one row of lathing, tiling along U (see `scripts/assets/bake_surface_maps.py`) */
  latheMap: THREE.Texture;
  /** `metal-detail.png`: plate undulation slopes and grunge, tiling */
  detailMap: THREE.Texture;
  studio: StudioLighting;
}

export interface CymbalMaterial {
  material: THREE.MeshBasicNodeMaterial;
  /** Updates uniforms only: no recompilation */
  setSurface(surface: SurfaceParams): void;
  /** `radius` and `bellRadius` in metres, `hammerDepth` in metres at relative depth 1 */
  setDimensions(radius: number, bellRadius: number, hammerDepth: number): void;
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
const TAP_OFFSETS = [0, 0.3, -0.3, 0.7, -0.7, 1.3, -1.3, 2.4, -2.4] as const;
const TAP_SPANS = [0.3, 0.35, 0.35, 0.5, 0.5, 0.85, 0.85, 1.6, 1.6] as const;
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

/** Karis' analytic fit of the split-sum environment BRDF: no lookup texture. */
function envBrdf(f0: Vec3Node, roughness: FloatNode, noV: FloatNode): Vec3Node {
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

function orthonormalAxes(direction: readonly [number, number, number]): {
  c: THREE.Vector3;
  u: THREE.Vector3;
  v: THREE.Vector3;
} {
  const c = new THREE.Vector3(...direction).normalize();
  const up = Math.abs(c.y) > 0.95 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(up, c).normalize();
  const v = new THREE.Vector3().crossVectors(c, u);
  return { c, u, v };
}

/**
 * Radiance of the analytic studio along `dir`. `blur` widens the panel edges (in tangent units),
 * which stands in for prefiltering by roughness: no environment texture is involved.
 */
function createStudio(studio: StudioLighting): (dir: Vec3Node, blur: FloatNode) => Vec3Node {
  const ceiling = new THREE.Color(studio.ceiling).multiplyScalar(studio.ambientIntensity);
  const floorColor = new THREE.Color(studio.floor).multiplyScalar(studio.ambientIntensity);
  const panels = studio.panels.map((panel) => {
    const { c, u, v } = orthonormalAxes(panel.direction);
    const color = new THREE.Color(panel.color).multiplyScalar(panel.intensity);
    return { panel, c, u, v, color };
  });
  const softBox = (x: FloatNode, half: number, blur: FloatNode): FloatNode =>
    smoothstep(float(half).sub(blur), float(half).add(blur), abs(x)).oneMinus();

  return (dir, blur) => {
    let radiance: Vec3Node = mix(
      vec3(floorColor.r, floorColor.g, floorColor.b),
      vec3(ceiling.r, ceiling.g, ceiling.b),
      dir.y.mul(0.5).add(0.5)
    );
    for (const { panel, c, u, v, color } of panels) {
      const facing = dot(dir, vec3(c.x, c.y, c.z));
      const inv = float(1.0).div(max(facing, float(0.05)));
      const x = dot(dir, vec3(u.x, u.y, u.z)).mul(inv);
      const y = dot(dir, vec3(v.x, v.y, v.z)).mul(inv);
      const edge = blur.add(panel.feather ?? 0);
      const window = softBox(x, panel.halfWidth, edge)
        .mul(softBox(y, panel.halfHeight, edge))
        .mul(smoothstep(0.0, 0.1, facing));
      // A real softbox is hotter in front of its lamp
      const nx = x.div(panel.halfWidth);
      const ny = y.div(panel.halfHeight);
      const hotspot = mix(float(1.0), exp2(nx.mul(nx).add(ny.mul(ny)).mul(-2.5)), panel.core ?? 0);
      radiance = radiance.add(vec3(color.r, color.g, color.b).mul(window).mul(hotspot));
    }
    return radiance;
  };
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
 * - lathing is an analytic spiral groove in the radius: seen up close it tilts the normal, and once
 *   it falls below a pixel its slope variance widens the radial GGX lobe instead, so it never aliases
 * - whatever the lathe did not reach (unlathed zones, bottoms of deep dimples) keeps the dark oxide scale
 * - the anisotropic lobe is integrated with several taps across the grooves into an analytic softbox studio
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

  /** studio gain, hammer relief, tonal band strength, plate undulation */
  const uLook = uniform(new THREE.Vector4(1, 1, 1, 1));

  const studioRadiance = createStudio(options.studio);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uLook.x);
  const hammerMap = options.hammerMap;
  const latheMap = options.latheMap;
  const detailMap = options.detailMap;
  const texel = options.hammerTexel * 1.5;

  const material = new THREE.MeshBasicNodeMaterial();

  material.colorNode = Fn(() => {
    const p = positionLocal;
    const geoN = normalize(normalLocal).toVar();
    const radius = uDimensions.x;
    const r = max(length(p.xz), float(1e-5)).toVar();
    // Direction of the grooves (around the axis) and across them (along the profile)
    const around = vec3(p.z.negate(), 0.0, p.x).div(r).toVar();
    const across = cross(around, geoN).toVar();

    const isTop = step(0.0, geoN.y);
    const grooves = mix(uBottomGrooves, uTopGrooves, isTop).toVar();
    const lathe = mix(uBottomLathe, uTopLathe, isTop).toVar();

    // --- Hammer marks: height map → slope. A dimple on top is a bump underneath, hence geoN.y
    const mapUv = uv();
    const depthHere = texture(hammerMap, mapUv).r.mul(uDimensions.z);
    const dU = texture(hammerMap, mapUv.add(vec2(texel, 0.0))).r.sub(
      texture(hammerMap, mapUv.sub(vec2(texel, 0.0))).r
    );
    const dV = texture(hammerMap, mapUv.add(vec2(0.0, texel))).r.sub(
      texture(hammerMap, mapUv.sub(vec2(0.0, texel))).r
    );
    const slopeScale = uDimensions.z.mul(uLook.y).div(radius.mul(4.0 * texel));
    // Hammering never leaves the plate a perfect cone: between the marks it undulates over a few
    // centimetres. Barely a degree or two, but it is what breaks the edges of the radial streaks
    const detail = texture(detailMap, p.xz.div(DETAIL_TILE)).toVar();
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
    const reached = smoothstep(lathe.z.mul(0.75), lathe.z.mul(1.25).add(1e-6), depthHere).oneMinus();
    const lathed = lathe.x.mul(coverage).mul(bellRaw.oneMinus()).mul(reached).toVar();

    // --- Lathing, uneven like a hand-fed tool. Drawn as rings rather than as the one spiral it
    // really is: the pitch of a spiral this fine cannot be told apart, and its phase made the
    // broad wave zigzag across narrow highlights
    const pixel = fwidth(r);
    const resolved = (pitch: FloatNode): FloatNode =>
      smoothstep(0.04, 0.14, pixel.div(pitch)).oneMinus();

    // Tonal grooves, read from a baked row of lathing: scalloped cuts whose pitch and depth
    // change from one turn to the next. Its mips average them out correctly at a distance
    const cut = texture(latheMap, vec2(r.div(grooves.x.mul(LATHE_GROOVES)), 0.5)).toVar();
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
    const grooveTone = mix(float(1.0), cut.g, saturate(grooves.y.mul(6.0)).mul(uLook.z));

    // Occlusion the shape casts on itself: the bell wall over the bow next to it, the mounting
    // hole, and the hollow of the bell seen from below
    const bellR = max(uDimensions.y, float(1e-3));
    const hasBell = step(2e-3, uDimensions.y);
    const beside = exp2(max(r.sub(bellR), float(0.0)).div(bellR.mul(0.22)).negate());
    const inside = smoothstep(bellR.mul(0.7), bellR.mul(1.05), r).oneMinus();
    const hole = exp2(max(r.sub(0.00635), float(0.0)).div(0.004).negate());
    const occlusion = float(1.0)
      .sub(beside.mul(step(bellR, r)).mul(isTop).mul(hasBell).mul(0.3))
      .sub(inside.mul(isTop.oneMinus()).mul(hasBell).mul(0.45))
      .mul(hole.mul(0.6).oneMinus())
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
    const tarnish = mix(float(1.0), mottle.mul(0.55).add(0.7), uRoughness.w);
    // Uneven oxidation and handling marks: faint on a new cymbal, plain on an aged one
    const grunge = detail.b.mul(uRoughness.w.mul(0.3).add(0.12));
    const f0 = uF0.mul(tarnish).mul(grunge.oneMinus()).mul(grooveTone);
    const bandRough = bands.mul(1.4).add(1.0).add(grunge.mul(1.5));
    const alphaGroove = sqrt(
      saturate(uRoughness.x.mul(uRoughness.x).mul(bandRough).mul(bandRough).add(aaKernel))
    ).toVar();
    const alphaRadial = sqrt(
      saturate(uRoughness.y.mul(uRoughness.y).add(hiddenVariance.mul(2.0)).add(aaKernel))
    ).toVar();
    const panelBlur = alphaGroove.mul(1.1).add(0.015).toVar();
    let metalLight: Vec3Node = vec3(0.0);
    for (let i = 0; i < TAP_OFFSETS.length; i++) {
      const tapN = normalize(N.add(B.mul(alphaRadial.mul(TAP_OFFSETS[i]!))));
      // Each tap stands for a span of the lobe: blur the lights by that span, or a narrow light
      // shows up as one ghost per tap
      const tapBlur = panelBlur.add(alphaRadial.mul(TAP_SPANS[i]! * 0.5));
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
      mix(vec3(0.03, 0.024, 0.02), vec3(0.075, 0.052, 0.032), mottle),
      vec3(0.028, 0.034, 0.04),
      scaleTone.mul(0.45)
    );
    const alphaRaw = sqrt(saturate(uRoughness.z.mul(uRoughness.z).add(aaKernel)));
    const scaleDiffuse = scaleAlbedo.mul(studio(N, float(1.2)));
    const scaleSpecular = studio(reflect(V.negate(), N), alphaRaw.mul(1.1).add(0.015)).mul(
      envBrdf(uF0.mul(0.045).add(0.02), sqrt(alphaRaw), noV)
    );
    const scale = scaleDiffuse.add(scaleSpecular).mul(occlusion);

    return mix(scale, metal, lathed);
  })();

  return {
    material,
    setSurface(surface) {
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
