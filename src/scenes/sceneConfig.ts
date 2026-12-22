import type { PostProfileConfig } from '@core/Types';

/**
 * Frozen artistic & look-dev parameters separated from rendering logic.
 * Rule (AGENTS.md): do NOT mutate approved values in this file during technical refactors
 * or optimizations unless the user explicitly asks for an aesthetic change.
 */
export const SCENE_CONFIG = {
  /** Dim pool of light on the wall behind the cymbal */
  backdrop: {
    centre: 0x393c41,
    edge: 0x101115,
    radius: 0.96,
  },
  /** Metres: the cymbal is modelled at real size */
  camera: {
    fov: 40,
    /**
     * Named views, in cymbal radii so they frame any diameter. `?view=<name>` opens one.
     * `position` is relative to `target`.
     */
    views: {
      hero: { position: [0.35, 1.58, 2.28], target: [0, -0.07, 0] },
      top: { position: [0, 3.3, 0.01], target: [0, 0, 0] },
      bell: { position: [0.12, 0.41, 0.63], target: [0, 0.15, 0] },
      edge: { position: [0.3, 0.26, 0.51], target: [0.59, 0, 0.52] },
      profile: { position: [0, 0.12, 3], target: [0, 0.06, 0] },
      under: { position: [0, -1.6, 2.4], target: [0, 0.04, 0] },
      stand: { position: [-4.6, 3.36, 7.72], target: [0, -2.52, 0] },
    },
    near: 0.01,
    far: 20,
    minDistance: 0.08,
    maxDistance: 3,
    zoomSpeed: 0.75,
  },
  /**
   * The studio itself is modelled in `scripts/assets/bake_studio_env.py` and baked into
   * `public/textures/studio-env.png`: to move a light, edit it there and run `pnpm bake:env`.
   */
  studio: {
    /** Overall multiplier on the light of the studio */
    gain: 0.89,
  },
  cymbal: {
    desktopDetail: { radialSamples: 160, angularSegments: 256 },
    mobileDetail: { radialSamples: 96, angularSegments: 160 },
    /** Side of the hammer height map in texels */
    desktopHammerMap: 2048,
    mobileHammerMap: 1024,
    /** Exaggeration of hammer-mark slopes; 1 is physical */
    hammerRelief: 1.24,
    /** Contrast between neighbouring rings of the lathing; 0 is perfectly even */
    tonalBands: 1,
    /** How uneven hammering leaves the plate between the marks; 0 is a perfect cone */
    undulation: 0.83,
  },
  strike: {
    /** Strength of a click, 0..1 */
    velocity: 0.9,
    /** Fraction of the radius beyond which a hit counts as an edge crash */
    edgeStart: 0.8,
    /** Peak tilt in radians for a full hit on the edge */
    swayAngle: 0.11,
    /** Sway rate in Hz and its decay time in seconds */
    swayFrequency: 1.5,
    swayDecay: 1.3,
  },
  postProfile: {
    bloomStrength: 0.11,
    bloomThreshold: 1.0,
    vignetteStrength: 0.35,
    tintStrength: 0,
  } satisfies Partial<PostProfileConfig>,
} as const;
