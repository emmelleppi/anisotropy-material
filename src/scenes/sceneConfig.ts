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
  camera: {
    fov: 60,
    position: { x: 0, y: 0, z: 2 },
    zoomSpeed: 0.75,
  },
  keyLight: {
    position: { x: 5, y: 2, z: 2 },
    color: 0xffffff,
    intensity: 1,
  },
  cymbal: {
    radius: 1,
    segments: 128,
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
