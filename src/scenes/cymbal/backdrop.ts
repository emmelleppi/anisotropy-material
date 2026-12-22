import type { Vec3Node } from '@backends/three-webgpu/tsl/commonNodes';
import { length, mix, screenUV, smoothstep, uniform, vec2, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';

export interface BackdropOptions {
  /** Linear colour behind the cymbal and at the corners of the picture */
  centre: number;
  edge: number;
  /** Radius of the glow as a fraction of the viewport height */
  radius: number;
}

export interface Backdrop {
  node: Vec3Node;
  /** Centre of the glow in screen UV (0..1, y down) and viewport aspect ratio */
  setFrame(centreX: number, centreY: number, aspect: number): void;
}

/**
 * A dim pool of light on a dark wall behind the cymbal: enough to give the picture depth and to
 * separate the dark side of the bronze from the background, without drawing a room.
 */
export function createBackdrop(options: BackdropOptions): Backdrop {
  /** centre x, centre y, aspect */
  const uFrame = uniform(new THREE.Vector3(0.5, 0.5, 16 / 9));
  const centre = new THREE.Color(options.centre);
  const edge = new THREE.Color(options.edge);
  const offset = screenUV.sub(uFrame.xy).mul(vec2(uFrame.z, 1.0));
  const node = mix(
    vec3(centre.r, centre.g, centre.b),
    vec3(edge.r, edge.g, edge.b),
    smoothstep(0.0, options.radius, length(offset))
  );
  return {
    node,
    setFrame(centreX, centreY, aspect) {
      uFrame.value.set(centreX, centreY, aspect);
    },
  };
}
