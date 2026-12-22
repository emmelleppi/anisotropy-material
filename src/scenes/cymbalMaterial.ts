import type { FloatNode, Vec2Node, Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import {
  abs,
  asin,
  atan,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  exp2,
  Fn,
  float,
  floor,
  frontFacing,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  positionWorld,
  pow,
  reflect,
  select,
  sin,
  texture,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';

const MIN_ROUGHNESS = 0.0525;
/** Mip levels stacked vertically in the RGBM equirectangular specular atlas */
const ENV_LODS = 6.0;
const RGBM_MAX_RANGE = 6.0;

export interface CymbalMaterialTextures {
  /** Split-sum BRDF LUT (x = scale, y = bias), stored with a 2.2 gamma */
  brdfLut: THREE.Texture;
  /** RGBM equirectangular specular environment, 6 mips stacked vertically */
  envSpecular: THREE.Texture;
  normal: THREE.Texture;
  anisotropy: THREE.Texture;
  anisotropyRotation: THREE.Texture;
}

export interface CymbalMaterialUniforms {
  color: Vec3Node;
  roughness: FloatNode;
  anisotropy: FloatNode;
  normalScale: FloatNode;
  repeat: FloatNode;
  lightPosition: Vec3Node;
  lightColor: Vec3Node;
}

const saturate = (x: FloatNode): FloatNode => clamp(x, 0.0, 1.0);

/** Schlick Fresnel with the spherical gaussian approximation (Lagarde 2012). */
function fresnelSchlick(f0: Vec3Node, f90: Vec3Node, product: FloatNode): Vec3Node {
  const fresnel = exp2(product.mul(-5.55473).sub(6.98316).mul(product));
  return f0.mul(fresnel.oneMinus()).add(f90.mul(fresnel));
}

/** Anisotropic GGX normal distribution (Burley 2012). */
function dGgxAnisotropic(
  at: FloatNode,
  ab: FloatNode,
  toH: FloatNode,
  boH: FloatNode,
  noH: FloatNode
): FloatNode {
  const a2 = at.mul(ab);
  const d = vec3(ab.mul(toH), at.mul(boH), a2.mul(noH));
  const b2 = a2.div(max(dot(d, d), float(1e-7)));
  return a2
    .mul(b2)
    .mul(b2)
    .mul(1 / Math.PI);
}

/** Height-correlated anisotropic Smith visibility (Heitz 2014). */
function vSmithGgxCorrelatedAnisotropic(
  at: FloatNode,
  ab: FloatNode,
  toV: FloatNode,
  boV: FloatNode,
  toL: FloatNode,
  boL: FloatNode,
  noV: FloatNode,
  noL: FloatNode
): FloatNode {
  const lambdaV = noL.mul(length(vec3(at.mul(toV), ab.mul(boV), noV)));
  const lambdaL = noV.mul(length(vec3(at.mul(toL), ab.mul(boL), noL)));
  return saturate(float(0.5).div(max(lambdaV.add(lambdaL), float(1e-5))));
}

function equirectUv(dir: Vec3Node): Vec2Node {
  const u = atan(dir.z, dir.x)
    .mul(1 / (2 * Math.PI))
    .add(0.5);
  const v = asin(clamp(dir.y, -1.0, 1.0))
    .mul(1 / Math.PI)
    .add(0.5);
  return vec2(u, v);
}

/**
 * Anisotropic metal for the cymbal surface, ported 1:1 from the original GLSL shader
 * (Filament anisotropic GGX + bent-normal split-sum IBL on an RGBM mip atlas).
 * Metalness is always 1: `color` is the specular F0 and there is no diffuse lobe.
 *
 * The mesh is expected to be a flat disc in its local XY plane facing +Z, so the tangent frame
 * is derived from the model matrix instead of a per-vertex tangent attribute.
 */
export function createCymbalMaterial(
  tex: CymbalMaterialTextures,
  u: CymbalMaterialUniforms
): THREE.MeshBasicNodeMaterial {
  const material = new THREE.MeshBasicNodeMaterial();
  material.side = THREE.DoubleSide;

  material.colorNode = Fn(() => {
    const face = select(frontFacing, float(1.0), float(-1.0));
    const axisX = normalize(modelWorldMatrix.mul(vec4(1.0, 0.0, 0.0, 0.0)).xyz);
    const axisZ = normalize(modelWorldMatrix.mul(vec4(0.0, 0.0, 1.0, 0.0)).xyz);
    const geoN = axisZ.mul(face);
    const geoT = axisX.mul(face);
    const geoB = normalize(cross(axisZ, axisX)).mul(face);

    const mapUv = uv().mul(u.repeat);

    // Tangent-space normal map
    const mapN = texture(tex.normal, mapUv).xyz.mul(2.0).sub(1.0);
    const N = normalize(
      geoT
        .mul(mapN.x.mul(u.normalScale))
        .add(geoB.mul(mapN.y.mul(u.normalScale)))
        .add(geoN.mul(mapN.z))
    ).toVar();

    const L = normalize(u.lightPosition.sub(positionWorld)).toVar();
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const H = normalize(L.add(V)).toVar();

    const roughness = clamp(u.roughness, MIN_ROUGHNESS, 1.0).toVar();
    const anisotropy = u.anisotropy.mul(texture(tex.anisotropy, mapUv).r).toVar();

    const f0 = u.color;
    const f90 = vec3(saturate(max(f0.r, max(f0.g, f0.b)).mul(25.0)));

    // Anisotropy direction, rotated in the tangent plane by the rotation map
    const rot = texture(tex.anisotropyRotation, mapUv)
      .r.mul(RGBM_MAX_RANGE)
      .mul(2 * Math.PI);
    const rawT = geoT.mul(sin(rot)).add(geoB.mul(cos(rot)));
    const T = normalize(rawT.sub(N.mul(dot(rawT, N)))).toVar();
    const B = normalize(cross(N, T)).toVar();

    const noL = saturate(dot(N, L)).toVar();
    const noV = saturate(dot(N, V));
    const noH = saturate(dot(N, H));
    const voH = saturate(dot(V, H));

    // Kulla 2017: tangent and bitangent roughness from a single roughness parameter
    const alpha = roughness.mul(roughness);
    const at = max(alpha.mul(anisotropy.add(1.0)), float(MIN_ROUGHNESS));
    const ab = max(alpha.mul(anisotropy.oneMinus()), float(MIN_ROUGHNESS));

    const F = fresnelSchlick(f0, f90, voH);
    const Vis = vSmithGgxCorrelatedAnisotropic(
      at,
      ab,
      dot(T, V),
      dot(B, V),
      dot(T, L),
      dot(B, L),
      noV,
      noL
    );
    const D = dGgxAnisotropic(at, ab, dot(T, H), dot(B, H), noH);
    const direct = f0.mul(F).mul(Vis.mul(D)).mul(u.lightColor).mul(noL);

    // Bent reflection vector stretches the environment along the grain
    const grainDir = select(anisotropy.greaterThanEqual(0.0), B, T);
    const grainNormal = cross(cross(grainDir, V), grainDir);
    const bend = abs(anisotropy).mul(saturate(max(roughness, float(MIN_ROUGHNESS)).mul(5.0)));
    const bentN = normalize(mix(N, grainNormal, bend));
    const R = reflect(V.negate(), bentN);

    // Split-sum IBL: blend two neighbouring levels of the stacked mip atlas
    const iblNoV = clamp(abs(dot(N, V)), 0.001, 1.0);
    const brdf = pow(texture(tex.brdfLut, vec2(iblNoV, roughness)).rgb, vec3(2.2));

    const lod = roughness.mul(ENV_LODS);
    const level0 = floor(lod);
    const level1 = min(float(ENV_LODS), level0.add(1.0));
    const baseUv = equirectUv(R).mul(vec2(1.0, 0.5)).toVar();
    const sampleLevel = (level: FloatNode): Vec3Node => {
      const scale = exp2(level.negate());
      const atlasUv = baseUv.mul(scale).add(vec2(0.0, scale.oneMinus()));
      // Explicit LOD: the atlas has no mip chain and its UVs are discontinuous
      const rgbm = texture(tex.envSpecular, atlasUv).level(float(0.0));
      return rgbm.rgb.mul(rgbm.a.mul(RGBM_MAX_RANGE));
    };
    const specularLight = mix(sampleLevel(level0), sampleLevel(level1), lod.sub(level0));

    // Bit of extra reflection for smooth materials
    const reflectivity = roughness.oneMinus().pow(2.0).mul(0.05);
    const indirect = specularLight.mul(f0.mul(brdf.x).add(brdf.y).add(reflectivity));

    return direct.add(indirect);
  })();

  return material;
}
