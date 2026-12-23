import { buildMeridian, type CymbalShape } from '@configurator/profile';
import * as THREE from 'three/webgpu';
import { MAX_BEND_RATIO } from './strikeMotion';

/** Match CPU ray intersections to the displaced vertices on subsequent hits. */
export class CymbalMesh extends THREE.Mesh {
  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    private readonly bend: Float32Array
  ) {
    super(geometry, material);
  }

  override getVertexPosition(index: number, target: THREE.Vector3): THREE.Vector3 {
    super.getVertexPosition(index, target);
    const b = this.bend;
    if (b[0] || b[1] || b[2] || b[3]) {
      const basis = this.geometry.getAttribute('bendBasis').array;
      const i = index * 4;
      target.y +=
        basis[i]! * b[0]! + basis[i + 1]! * b[1]! + basis[i + 2]! * b[2]! + basis[i + 3]! * b[3]!;
    }
    return target;
  }
}

export interface CymbalGeometryOptions {
  /** Samples along the radius of each face */
  radialSamples: number;
  /** Segments around the axis */
  angularSegments: number;
}

/**
 * Revolves the cymbal cross-section around +Y into a closed solid with real thickness,
 * a rounded edge and a mounting hole. UVs are a top-down planar projection, so they have
 * no pole and no seam.
 */
export function createCymbalGeometry(
  shape: CymbalShape,
  options: CymbalGeometryOptions
): THREE.BufferGeometry {
  const meridian = buildMeridian(shape, options.radialSamples);
  const rows = meridian.count;
  const segments = Math.max(8, Math.floor(options.angularSegments));
  const columns = segments + 1;

  const positions = new Float32Array(rows * columns * 3);
  const normals = new Float32Array(rows * columns * 3);
  const uvs = new Float32Array(rows * columns * 2);
  const basis = new Float32Array(rows * columns * 4);
  const fixed = Math.max(shape.bellRadius, shape.holeRadius);
  const invDiameter = 1 / (shape.radius * 2);

  for (let j = 0; j < columns; j++) {
    const theta = (j / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const c2 = Math.cos(2 * theta),
      s2 = Math.sin(2 * theta);
    const c3 = Math.cos(3 * theta),
      s3 = Math.sin(3 * theta);
    for (let i = 0; i < rows; i++) {
      const r = meridian.positions[i * 2]!;
      const nr = meridian.normals[i * 2]!;
      const v = (j * rows + i) * 3;
      positions[v] = r * cos;
      positions[v + 1] = meridian.positions[i * 2 + 1]!;
      positions[v + 2] = r * sin;
      normals[v] = nr * cos;
      normals[v + 1] = meridian.normals[i * 2 + 1]!;
      normals[v + 2] = nr * sin;
      const t = (j * rows + i) * 2;
      uvs[t] = r * cos * invDiameter + 0.5;
      uvs[t + 1] = 0.5 - r * sin * invDiameter;
      // Same displacement on both faces. Zero value and slope at the cup.
      const q = (Math.max(0, r - fixed) / (shape.radius - fixed)) ** 2;
      const k = (j * rows + i) * 4;
      basis[k] = q * c2;
      basis[k + 1] = q * s2;
      basis[k + 2] = q * c3;
      basis[k + 3] = q * s3;
    }
  }

  // The outline is closed: the last row joins back to the first
  const indices = new Uint32Array(rows * segments * 6);
  let cursor = 0;
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < rows; i++) {
      const iNext = (i + 1) % rows;
      const a = j * rows + i;
      const b = (j + 1) * rows + i;
      const c = j * rows + iNext;
      const d = (j + 1) * rows + iNext;
      indices[cursor++] = a;
      indices[cursor++] = b;
      indices[cursor++] = c;
      indices[cursor++] = c;
      indices[cursor++] = b;
      indices[cursor++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('bendBasis', new THREE.BufferAttribute(basis, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  const margin = shape.radius * MAX_BEND_RATIO;
  geometry.boundingSphere!.radius += margin;
  geometry.boundingBox!.min.y -= margin;
  geometry.boundingBox!.max.y += margin;
  return geometry;
}
