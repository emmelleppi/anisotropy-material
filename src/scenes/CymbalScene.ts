import type { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import type { ConfiguratorStore } from '@configurator/ConfiguratorStore';
import type { CymbalSpec } from '@configurator/CymbalSpec';
import { BELL_SHAPES, CYMBAL_TYPES, WEIGHT_CLASSES } from '@configurator/catalog';
import { type CymbalShape, deriveShape } from '@configurator/profile';
import type { Engine } from '@core/Engine';
import type { FrameContext, SceneController } from '@core/Types';
import { uniform } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createCymbalGeometry } from './cymbal/geometry';
import { type CymbalMaterialTextures, createCymbalMaterial } from './cymbal/material';
import { SCENE_CONFIG } from './sceneConfig';

const TEXTURES = {
  brdfLut: 'textures/brdf-lut.png',
  envSpecular: 'textures/env-specular-rgbm.png',
  normal: 'textures/hammer-normal.jpg',
  anisotropy: 'textures/anisotropy.jpg',
  anisotropyRotation: 'textures/anisotropy-rotation.jpg',
} as const satisfies Record<keyof CymbalMaterialTextures, string>;

type TextureKey = keyof typeof TEXTURES;

/** Surface maps tile across the disc; the lookup tables must not wrap or build mips. */
const TILED: Record<TextureKey, boolean> = {
  brdfLut: false,
  envSpecular: false,
  normal: true,
  anisotropy: true,
  anisotropyRotation: true,
};

const listOptions = (labels: Record<string, string | { label: string }>): Record<string, string> =>
  Object.fromEntries(Object.entries(labels).map(([id, v]) => [typeof v === 'string' ? v : v.label, id]));

/**
 * Orbitable cymbal viewer. The cymbal is a solid of revolution rebuilt from the `ConfiguratorStore`
 * spec whenever it changes, shaded by a custom anisotropic-metal `NodeMaterial`
 * (no Three.js PBR materials or lights). Shape and surface are live-tunable under `?debug`.
 */
export class CymbalScene implements SceneController {
  private readonly engine: Engine;
  private readonly backend: ThreeWebGPUBackend;

  private readonly store: ConfiguratorStore;

  private readonly root = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private shape: CymbalShape;
  private unsubscribe: (() => void) | null = null;

  private readonly uColor = uniform(new THREE.Color(SCENE_CONFIG.cymbal.color));
  private readonly uRoughness = uniform(SCENE_CONFIG.cymbal.roughness);
  private readonly uAnisotropy = uniform(SCENE_CONFIG.cymbal.anisotropy);
  private readonly uNormalScale = uniform(SCENE_CONFIG.cymbal.normalScale);
  private readonly uRepeat = uniform(SCENE_CONFIG.cymbal.repeat);
  private readonly uLightPosition = uniform(
    new THREE.Vector3(
      SCENE_CONFIG.keyLight.position.x,
      SCENE_CONFIG.keyLight.position.y,
      SCENE_CONFIG.keyLight.position.z
    )
  );
  private readonly uLightColor = uniform(
    new THREE.Color(SCENE_CONFIG.keyLight.color).multiplyScalar(SCENE_CONFIG.keyLight.intensity)
  );

  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor(engine: Engine, backend: ThreeWebGPUBackend, store: ConfiguratorStore) {
    this.engine = engine;
    this.backend = backend;
    this.store = store;
    this.shape = deriveShape(store.spec);
  }

  preInit(): void {
    const base = this.engine.settings.assetsBaseUrl;
    this.engine.assets.queueImageBitmap(
      'blue-noise',
      `${base}textures/blue-noise.png`,
      { premultiplyAlpha: 'none', colorSpaceConversion: 'none' },
      1
    );
    for (const key of Object.keys(TEXTURES) as TextureKey[]) {
      // Raw data textures: no colour conversion, and alpha must stay straight for RGBM.
      // Flipped at decode time so UVs match on both WebGPU and the WebGL2 fallback.
      this.engine.assets.queueImageBitmap(
        `cymbal:${key}`,
        `${base}${TEXTURES[key]}`,
        { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' },
        2
      );
    }
  }

  init(): void {
    if (this.engine.assets.has('blue-noise')) {
      this.backend.setBlueNoiseBitmap(this.engine.assets.get<ImageBitmap>('blue-noise'));
    }

    const maxAnisotropy = this.backend.renderer.getMaxAnisotropy();
    const textures = {} as CymbalMaterialTextures;
    for (const key of Object.keys(TEXTURES) as TextureKey[]) {
      const tex = new THREE.Texture(this.engine.assets.get<ImageBitmap>(`cymbal:${key}`));
      const tiled = TILED[key];
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.wrapS = tex.wrapT = tiled ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = tiled;
      tex.minFilter = tiled ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = tiled ? maxAnisotropy : 1;
      tex.needsUpdate = true;
      textures[key] = tex;
      this.disposables.push(tex);
    }

    const material = createCymbalMaterial(textures, {
      color: this.uColor.rgb,
      roughness: this.uRoughness,
      anisotropy: this.uAnisotropy,
      normalScale: this.uNormalScale,
      repeat: this.uRepeat,
      lightPosition: this.uLightPosition,
      lightColor: this.uLightColor.rgb,
    });
    this.mesh = new THREE.Mesh(this.buildGeometry(), material);
    this.root.add(this.mesh);
    this.disposables.push(material);
    this.unsubscribe = this.store.onChange.add(() => this.rebuild());

    this.backend.defaultPostProfile.blend(SCENE_CONFIG.postProfile, 1);
    this.backend.scene.background = new THREE.Color(SCENE_CONFIG.palette.background);
    this.backend.scene.add(this.root);

    this.setupCamera();
    this.setupDebugGui();
  }

  private buildGeometry(): THREE.BufferGeometry {
    const detail = this.engine.capabilities.isMobile
      ? SCENE_CONFIG.cymbal.mobileDetail
      : SCENE_CONFIG.cymbal.desktopDetail;
    return createCymbalGeometry(this.shape, detail);
  }

  /** Runs on configuration changes only, never per frame. */
  private rebuild(): void {
    this.shape = deriveShape(this.store.spec);
    if (!this.mesh) return;
    this.mesh.geometry.dispose();
    this.mesh.geometry = this.buildGeometry();
    this.backend.resetTemporalHistory();
  }

  private setupCamera(): void {
    const rig = this.backend.cameraRig;
    const { fov, position, zoomSpeed, near, far, minDistance, maxDistance } = SCENE_CONFIG.camera;
    rig.camera.near = near;
    rig.camera.far = far;
    rig.baseFov = fov;
    rig.basePosition.set(position.x, position.y, position.z);
    rig.target.set(0, 0, 0);
    rig.camera.position.copy(rig.basePosition);
    rig.camera.lookAt(rig.target);
    rig.resize(this.engine.viewport);

    // A configurator is always orbitable, not only under `?debug`
    const orbit = rig.enableOrbitControls(this.engine.canvas);
    orbit.zoomSpeed = zoomSpeed;
    orbit.minDistance = minDistance;
    orbit.maxDistance = maxDistance;
    orbit.target.copy(rig.target);
    orbit.update();
  }

  private setupDebugGui(): void {
    const gui = this.engine.debugGui;
    if (!gui) return;

    this.setupSpecGui();

    const folder = gui.addFolder('06 · Surface', true);
    if (!folder) return;

    const state = {
      color: SCENE_CONFIG.cymbal.color as number,
      roughness: SCENE_CONFIG.cymbal.roughness as number,
      anisotropy: SCENE_CONFIG.cymbal.anisotropy as number,
      normalScale: SCENE_CONFIG.cymbal.normalScale as number,
      repeat: SCENE_CONFIG.cymbal.repeat as number,
    };
    gui.sceneLooks.cymbal = state;

    folder.addBinding(state, 'color', { label: 'Color', view: 'color' }).on('change', (ev) => {
      this.uColor.value.setHex(ev.value);
    });
    folder
      .addBinding(state, 'roughness', { label: 'Roughness', min: 0, max: 1, step: 0.001 })
      .on('change', (ev) => {
        this.uRoughness.value = ev.value;
      });
    folder
      .addBinding(state, 'anisotropy', { label: 'Anisotropy', min: 0, max: 1, step: 0.001 })
      .on('change', (ev) => {
        this.uAnisotropy.value = ev.value;
      });
    folder
      .addBinding(state, 'normalScale', { label: 'Normal Scale', min: 0, max: 1, step: 0.001 })
      .on('change', (ev) => {
        this.uNormalScale.value = ev.value;
      });
    folder
      .addBinding(state, 'repeat', { label: 'Repeat', min: 1, max: 16, step: 0.01 })
      .on('change', (ev) => {
        this.uRepeat.value = ev.value;
      });
  }

  private setupSpecGui(): void {
    const gui = this.engine.debugGui;
    const folder = gui?.addFolder('05 · Cymbal', true);
    if (!gui || !folder) return;

    const state: CymbalSpec = { ...this.store.spec };
    const info = { mass: '', thickness: '' };
    const describe = (): void => {
      const s = this.shape;
      info.mass = `${Math.round(s.mass * 1000)} g`;
      info.thickness = `${(s.centerThickness * 1000).toFixed(2)} → ${(s.edgeThickness * 1000).toFixed(2)} mm`;
    };
    describe();

    const bind = <K extends keyof CymbalSpec>(key: K, params: Record<string, unknown>): void => {
      folder.addBinding(state, key, params).on('change', (ev) => {
        this.store.update({ [key]: ev.value } as Partial<CymbalSpec>);
      });
    };
    const slider = { min: 0, max: 1, step: 0.01 };
    bind('type', { label: 'Type', options: listOptions(CYMBAL_TYPES) });
    bind('diameter', { label: 'Diameter (in)', min: 6, max: 24, step: 1 });
    bind('weight', { label: 'Weight', options: listOptions(WEIGHT_CLASSES) });
    bind('bellShape', { label: 'Bell', options: listOptions(BELL_SHAPES) });
    bind('bellSize', { label: 'Bell Size', ...slider });
    bind('bellHeight', { label: 'Bell Height', ...slider });
    bind('profile', { label: 'Profile', ...slider });
    bind('taper', { label: 'Taper', ...slider });
    folder.addBinding(info, 'mass', { label: 'Mass', readonly: true });
    folder.addBinding(info, 'thickness', { label: 'Thickness', readonly: true });

    // The store clamps values and resets fields on a type change: mirror it back into the panel
    this.store.onChange.add((spec) => {
      Object.assign(state, spec);
      describe();
      gui.instance?.refresh();
    });
  }

  update(ctx: FrameContext): void {
    this.backend.cameraRig.update(ctx.dt, this.engine.input);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.mesh?.geometry.dispose();
    this.mesh = null;
    this.backend.scene.remove(this.root);
    this.root.clear();
    this.backend.scene.background = null;
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
