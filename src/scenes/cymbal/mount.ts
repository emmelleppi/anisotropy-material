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
  positionWorld,
  reflect,
  sin,
  step,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createStudio, envBrdf, FELT_RADIUS, FLOOR_DEPTH, STAND_FEET } from './studio';

/** What each piece is made of: index into the `part` vertex attribute */
const CHROME = 0;
const FELT = 1;
const NYLON = 2;

const FELT_HEIGHT = 0.011;
const ROD_RADIUS = 0.004;

export interface CymbalMount {
  mesh: THREE.Mesh;
  /** Rebuilds the hardware around the mounting hole of a new shape. */
  setShape(shape: CymbalShape): void;
  setGain(studioGain: number): void;
  dispose(): void;
}

interface Piece {
  geometry: THREE.BufferGeometry;
  part: number;
}

function cylinder(radius: number, yBottom: number, yTop: number, part: number, segments = 32): Piece {
  const geometry = new THREE.CylinderGeometry(radius, radius, yTop - yBottom, segments, 1);
  geometry.translate(0, (yTop + yBottom) / 2, 0);
  return { geometry, part };
}

const _up = new THREE.Vector3(0, 1, 0);

/** A tube from one point to another. */
function strut(from: THREE.Vector3, to: THREE.Vector3, radius: number, part: number): Piece {
  const span = to.clone().sub(from);
  const geometry = new THREE.CylinderGeometry(radius, radius, span.length(), 16, 1);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_up, span.clone().normalize()));
  geometry.translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
  return { geometry, part };
}

/** Joins the pieces into one indexed geometry with a `part` attribute, and frees them. */
function merge(pieces: Piece[]): THREE.BufferGeometry {
  let vertexCount = 0;
  let indexCount = 0;
  for (const { geometry } of pieces) {
    vertexCount += geometry.getAttribute('position').count;
    indexCount += geometry.getIndex()?.count ?? 0;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const parts = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  let v = 0;
  let i = 0;
  for (const { geometry, part } of pieces) {
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    positions.set(position.array as Float32Array, v * 3);
    normals.set(geometry.getAttribute('normal').array as Float32Array, v * 3);
    parts.fill(part, v, v + position.count);
    if (index) {
      for (let k = 0; k < index.count; k++) indices[i + k] = index.getX(k) + v;
      i += index.count;
    }
    v += position.count;
    geometry.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('part', new THREE.BufferAttribute(parts, 1));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

/**
 * The top of a cymbal stand, from the wing nut down: rod, nylon sleeve through the hole, a felt
 * above and one below on a steel washer, tilter, and the tubes going down to the floor.
 * Sizes are those of common 8 mm hardware.
 */
function buildGeometry(shape: CymbalShape): THREE.BufferGeometry {
  // The felts rest where their rim meets the cymbal, so neither pokes through a sloped bell
  const rim = Math.min(FELT_RADIUS, shape.radius);
  const half = shape.thickness(rim) / 2;
  const seatTop = Math.min(shape.height(rim), shape.height(shape.holeRadius)) + half;
  const seatBottom = Math.min(shape.height(rim), shape.height(shape.holeRadius)) - half;
  const holeTop = shape.height(shape.holeRadius) + half;

  const feltTop = Math.max(seatTop, holeTop - FELT_HEIGHT * 0.5) + FELT_HEIGHT;
  const washerTop = seatBottom - FELT_HEIGHT;
  const washerBottom = washerTop - 0.002;
  const rodBottom = washerBottom - 0.045;
  const tilterBottom = rodBottom - 0.032;
  const tubeBottom = tilterBottom - 0.3;
  const floorY = -FLOOR_DEPTH;

  const pieces: Piece[] = [
    cylinder(ROD_RADIUS, rodBottom, feltTop + 0.016, CHROME, 20),
    cylinder(shape.holeRadius * 0.9, seatBottom - 0.001, feltTop - 0.001, NYLON, 24),
    cylinder(FELT_RADIUS, feltTop - FELT_HEIGHT, feltTop, FELT),
    cylinder(FELT_RADIUS, washerTop, seatBottom, FELT),
    cylinder(FELT_RADIUS + 0.001, washerBottom, washerTop, CHROME),
    // Wing nut: a hub and two wings
    cylinder(0.0075, feltTop, feltTop + 0.008, CHROME, 20),
    cylinder(0.013, rodBottom - 0.004, rodBottom + 0.004, CHROME),
    cylinder(0.0105, tilterBottom, rodBottom - 0.004, CHROME),
    cylinder(0.008, tubeBottom, tilterBottom, CHROME, 24),
    cylinder(0.0135, tubeBottom - 0.03, tubeBottom, NYLON, 24),
    cylinder(0.0111, floorY + 0.58, tubeBottom - 0.03, CHROME, 24),
    cylinder(0.0155, floorY + 0.55, floorY + 0.58, NYLON, 24),
    cylinder(0.0127, floorY + 0.06, floorY + 0.55, CHROME, 24),
    // Sliding collar the braces hang from, and the hub the legs hinge on
    cylinder(0.017, floorY + 0.12, floorY + 0.15, NYLON, 24),
    cylinder(0.018, floorY + 0.47, floorY + 0.5, NYLON, 24),
  ];
  // Tripod: a leg down to each rubber foot, and a brace from the collar to its middle
  for (const [x, z] of STAND_FEET) {
    const hinge = new THREE.Vector3(x * 0.045, floorY + 0.485, z * 0.045);
    const foot = new THREE.Vector3(x, floorY + 0.02, z);
    const knee = hinge.clone().lerp(foot, 0.55);
    pieces.push(strut(hinge, foot, 0.0075, CHROME));
    pieces.push(strut(new THREE.Vector3(x * 0.045, floorY + 0.135, z * 0.045), knee, 0.005, CHROME));
    pieces.push(
      strut(foot.clone().lerp(hinge, 0.06), new THREE.Vector3(x * 1.04, floorY, z * 1.04), 0.013, NYLON)
    );
  }
  for (const side of [-1, 1]) {
    // Each wing is a small thick coin standing on its edge, leaning outwards
    const wing = new THREE.CylinderGeometry(0.0042, 0.0042, 0.003, 20, 1);
    wing.rotateX(Math.PI / 2);
    wing.scale(1.5, 1, 1);
    wing.rotateZ(side * -0.45);
    wing.translate(side * 0.0115, feltTop + 0.0055, 0);
    pieces.push({ geometry: wing, part: CHROME });
  }
  return merge(pieces);
}

export function createCymbalMount(envMap: THREE.Texture, shape: CymbalShape): CymbalMount {
  /** y of the underside of the cymbal at the mount, radius of the cymbal, studio gain */
  const uPlate = uniform(new THREE.Vector3(0, shape.radius, 1));
  const studioRadiance = createStudio(envMap);
  const studio = (dir: Vec3Node, blur: FloatNode): Vec3Node => studioRadiance(dir, blur).mul(uPlate.z);

  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    const part = attribute('part', 'float');
    const N = normalize(normalWorld).toVar();
    const V = normalize(cameraPosition.sub(positionWorld)).toVar();
    const R = reflect(V.negate(), N).toVar();
    const noV = clamp(dot(N, V), 0.001, 1.0);

    // The cymbal is a disc overhead for everything below it: it hides the studio from rays that
    // go up, and from most of the sky a matt surface would gather
    const depth = max(uPlate.x.sub(positionWorld.y), float(0.0)).toVar();
    const below = step(1e-4, depth);
    const reach = depth.mul(length(R.xz)).div(max(R.y, float(1e-3)));
    const hidden = below.mul(step(0.0, R.y)).mul(step(reach, uPlate.y));
    const covered = uPlate.y.mul(uPlate.y).div(uPlate.y.mul(uPlate.y).add(depth.mul(depth)));
    const skylight = below.mul(covered).mul(0.8).oneMinus();
    // Above it, rays that go down meet the bell and come back as bronze
    const bounced = below.oneMinus().mul(step(R.y, 0.0));
    const seen = mix(R, vec3(R.x, R.y.negate(), R.z), bounced);
    const tint = mix(vec3(1.0), vec3(0.85, 0.68, 0.42), bounced).mul(
      mix(float(1.0), float(0.06), hidden)
    );

    // A thin tube turns its whole normal within a few pixels: widen the reflection by as much,
    // or its highlight breaks into a dotted line
    const curve = min(length(fwidth(N)), float(1.0));
    const chrome = studio(seen, curve.mul(0.7).add(0.14))
      .mul(tint)
      .mul(envBrdf(vec3(0.56, 0.56, 0.57), float(0.2), noV));

    // Wool felt: matt, with a fibre grain a millimetre or two across
    const cell = positionWorld.mul(700.0);
    const grain = fract(sin(dot(cell.xz.add(cell.y), vec2(127.1, 311.7))).mul(43758.5453));
    const sky = studio(mix(N, vec3(0.0, 1.0, 0.0), 0.5), float(1.2)).mul(skylight);
    const felt = vec3(0.62, 0.6, 0.56).mul(grain.mul(0.25).add(0.75)).mul(sky);

    const nylon = vec3(0.02)
      .mul(sky)
      .add(
        studio(seen, float(0.2))
          .mul(tint)
          .mul(envBrdf(vec3(0.04), float(0.45), noV))
      );

    const color = mix(mix(chrome, felt, step(0.5, part)), nylon, step(1.5, part));
    return color;
  })();

  const mesh = new THREE.Mesh(buildGeometry(shape), material);
  const setPlate = (s: CymbalShape): void => {
    const rim = Math.min(FELT_RADIUS, s.radius);
    uPlate.value.x = s.height(rim) - s.thickness(rim) / 2;
    uPlate.value.y = s.radius;
  };
  setPlate(shape);

  return {
    mesh,
    setShape(next) {
      mesh.geometry.dispose();
      mesh.geometry = buildGeometry(next);
      setPlate(next);
    },
    setGain(studioGain) {
      uPlate.value.z = studioGain;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
