import { buildMeridian, type CymbalShape } from '@configurator/profile';
import * as THREE from 'three/webgpu';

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
  const invDiameter = 1 / (shape.radius * 2);

  for (let j = 0; j < columns; j++) {
    const theta = (j / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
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
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return geometry;
}
