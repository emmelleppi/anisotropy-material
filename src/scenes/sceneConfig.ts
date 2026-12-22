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
    /**
     * Named views, in cymbal radii so they frame any diameter. `?view=<name>` opens one.
     * `position` is relative to `target`.
     */
    views: {
      hero: { position: [0, 1.75, 2.5], target: [0, 0.04, 0] },
      top: { position: [0, 3.3, 0.01], target: [0, 0, 0] },
      bell: { position: [0.25, 0.55, 0.75], target: [0, 0.1, 0] },
      edge: { position: [0.35, 0.3, 0.75], target: [0.55, 0, 0.35] },
      profile: { position: [0, 0.12, 3], target: [0, 0.06, 0] },
      under: { position: [0, -1.6, 2.4], target: [0, 0.04, 0] },
    },
    near: 0.01,
    far: 20,
    minDistance: 0.08,
    maxDistance: 3,
    zoomSpeed: 0.75,
  },
  /** Softboxes of the analytic studio; directions point from the cymbal to each panel */
  studio: {
    panels: [
      // Large overhead key, slightly behind the cymbal: draws the radial streak on the bow
      {
        direction: [0.15, 1, -0.45],
        halfWidth: 0.55,
        halfHeight: 0.32,
        color: 0xfff1e0,
        intensity: 1.7,
      },
      // Narrow strip from the left for a rim line on bell and edge
      { direction: [-1, 0.45, 0.2], halfWidth: 0.07, halfHeight: 0.7, color: 0xfff6ea, intensity: 2.2 },
      // Broad front fill
      { direction: [0.6, 0.5, 1], halfWidth: 0.45, halfHeight: 0.45, color: 0xffffff, intensity: 0.45 },
      // Floor bounce, so the underside is readable
      { direction: [0, -1, 0.15], halfWidth: 0.9, halfHeight: 0.9, color: 0xffe9d0, intensity: 0.3 },
    ],
    ceiling: 0x34322f,
    floor: 0x100e0c,
    ambientIntensity: 0.9,
    /** Overall multiplier on every light of the studio */
    gain: 1,
  },
  cymbal: {
    desktopDetail: { radialSamples: 160, angularSegments: 256 },
    mobileDetail: { radialSamples: 96, angularSegments: 160 },
    /** Side of the hammer height map in texels */
    desktopHammerMap: 2048,
    mobileHammerMap: 1024,
    /** Exaggeration of hammer-mark slopes; 1 is physical */
    hammerRelief: 1,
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
    bloomStrength: 0.25,
    bloomThreshold: 1.0,
    tintStrength: 0,
  } satisfies Partial<PostProfileConfig>,
} as const;
