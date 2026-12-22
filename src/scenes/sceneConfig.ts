import type { PostProfileConfig } from '@core/Types';

/**
 * Frozen artistic & look-dev parameters separated from rendering logic.
 * Rule (AGENTS.md): do NOT mutate approved values in this file during technical refactors
 * or optimizations unless the user explicitly asks for an aesthetic change.
 */
export const SCENE_CONFIG = {
  /** Dim pool of light on the wall behind the cymbal */
  backdrop: {
    centre: 0x16130f,
    edge: 0x020202,
    radius: 0.85,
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
      // Key: a tall strip above and behind, hot in the middle. Across the grooves it stretches
      // into the bright radial streak of the bow; everywhere else the bronze falls into shadow
      {
        direction: [0.06, 0.8, -0.62],
        halfWidth: 0.2,
        halfHeight: 0.6,
        color: 0xfff0dc,
        intensity: 3.8,
        core: 0.8,
        feather: 0.22,
      },
      // Slightly cooler strip from the left: a second, fainter streak and a rim line on bell and edge
      {
        direction: [-1, 0.5, 0.15],
        halfWidth: 0.09,
        halfHeight: 0.7,
        color: 0xf1f4ff,
        intensity: 1.8,
        core: 0.5,
        feather: 0.1,
      },
      // Low warm kicker from the right, grazing the hammer marks
      {
        direction: [1, 0.22, 0.35],
        halfWidth: 0.1,
        halfHeight: 0.3,
        color: 0xffd9a8,
        intensity: 0.9,
        core: 0.5,
        feather: 0.1,
      },
      // Broad front fill, just enough to keep the near side out of black
      { direction: [0.3, 0.6, 1], halfWidth: 0.5, halfHeight: 0.4, color: 0xffffff, intensity: 0.2 },
      // Floor bounce, so the underside is readable
      { direction: [0, -1, 0.15], halfWidth: 0.9, halfHeight: 0.9, color: 0xffe9d0, intensity: 0.3 },
    ],
    ceiling: 0x1c1b1a,
    floor: 0x0a0908,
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
    /** Contrast between neighbouring rings of the lathing; 0 is perfectly even */
    tonalBands: 1,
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
    bloomStrength: 0.3,
    bloomThreshold: 1.0,
    vignetteStrength: 0.35,
    tintStrength: 0,
  } satisfies Partial<PostProfileConfig>,
} as const;
