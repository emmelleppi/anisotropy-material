import type { PostProfileConfig } from '@core/Types';

/**
 * Frozen artistic & look-dev parameters separated from rendering logic.
 * Rule (AGENTS.md): do NOT mutate approved values in this file during technical refactors
 * or optimizations unless the user explicitly asks for an aesthetic change.
 */
export const SCENE_CONFIG = {
  palette: {
    background: 0x000000,
  },
  /** Metres: the cymbal is modelled at real size */
  camera: {
    fov: 40,
    position: { x: 0, y: 0.52, z: 0.62 },
    near: 0.01,
    far: 20,
    minDistance: 0.08,
    maxDistance: 3,
    zoomSpeed: 0.75,
  },
  keyLight: {
    position: { x: 2, y: 3, z: -2.5 },
    color: 0xffffff,
    intensity: 1,
  },
  cymbal: {
    desktopDetail: { radialSamples: 160, angularSegments: 256 },
    mobileDetail: { radialSamples: 96, angularSegments: 160 },
    color: 0xdaa520,
    roughness: 0.5,
    anisotropy: 1,
    normalScale: 0.1,
    repeat: 8,
  },
  postProfile: {
    bloomStrength: 0.5,
    bloomThreshold: 0.9,
    tintStrength: 0,
  } satisfies Partial<PostProfileConfig>,
} as const;
