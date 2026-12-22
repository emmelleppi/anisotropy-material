export type BackendKind = 'three-webgpu' | 'typegpu' | 'vgpu' | 'native-webgpu';

export interface Vec2Like {
  x: number;
  y: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface QuatLike {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface ViewportMetrics {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  dprWidth: number;
  dprHeight: number;
  renderWidth: number;
  renderHeight: number;
  aspect: number;
  isMobileLayout: boolean;
}

export interface PostProfileConfig {
  exposure: number;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  lensFlareIntensity: number;
  lensFlareThreshold: number;
  lensFlareGhosts: number;
  lensFlareHalo: number;
  lensFlareChromatic: number;
  bokehFocusDistance: number;
  bokehAperture: number;
  bokehMaxBlur: number;
  gtaoIntensity: number;
  gtaoRadius: number;
  sharpenStrength: number;
  chromaticAberration: number;
  filmGrainStrength: number;
  vignetteStrength: number;
  vignetteSmoothness: number;
  saturation: number;
  contrast: number;
  brightness: number;
  tintHex: number;
  tintStrength: number;
  ditherStrength: number;
}

export interface BackendStats {
  backendLabel: string;
  isWebGPU: boolean;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  gpuTimeMs: number | null;
}

export interface FrameContext {
  dt: number;
  elapsed: number;
  tick: number;
  viewport: ViewportMetrics;
}

export interface SceneController {
  preInit?(): void;
  init(): Promise<void> | void;
  start?(): void;
  resize?(viewport: ViewportMetrics): void;
  preUpdate?(ctx: FrameContext): void;
  update(ctx: FrameContext): void;
  postUpdate?(ctx: FrameContext): void;
  dispose(): void;
}
