import type { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import type { Engine } from '@core/Engine';
import type { FrameContext, SceneController } from '@core/Types';
import { uniform } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { type CymbalMaterialTextures, createCymbalMaterial } from './cymbalMaterial';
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

/**
 * Orbitable cymbal viewer: a single disc shaded by a custom anisotropic-metal `NodeMaterial`
 * (no Three.js PBR materials or lights). Surface parameters are live-tunable under `?debug`.
 */
export class CymbalScene implements SceneController {
  private readonly engine: Engine;
  private readonly backend: ThreeWebGPUBackend;

  private readonly root = new THREE.Group();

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

  constructor(engine: Engine, backend: ThreeWebGPUBackend) {
    this.engine = engine;
    this.backend = backend;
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

    const geometry = new THREE.CircleGeometry(SCENE_CONFIG.cymbal.radius, SCENE_CONFIG.cymbal.segments);
    const material = createCymbalMaterial(textures, {
      color: this.uColor.rgb,
      roughness: this.uRoughness,
      anisotropy: this.uAnisotropy,
      normalScale: this.uNormalScale,
      repeat: this.uRepeat,
      lightPosition: this.uLightPosition,
      lightColor: this.uLightColor.rgb,
    });
    this.root.add(new THREE.Mesh(geometry, material));
    this.disposables.push(geometry, material);

    this.backend.defaultPostProfile.blend(SCENE_CONFIG.postProfile, 1);
    this.backend.scene.background = new THREE.Color(SCENE_CONFIG.palette.background);
    this.backend.scene.add(this.root);

    this.setupCamera();
    this.setupDebugGui();
  }

  private setupCamera(): void {
    const rig = this.backend.cameraRig;
    const { fov, position, zoomSpeed } = SCENE_CONFIG.camera;
    rig.baseFov = fov;
    rig.basePosition.set(position.x, position.y, position.z);
    rig.target.set(0, 0, 0);
    rig.camera.position.copy(rig.basePosition);
    rig.camera.lookAt(rig.target);
    rig.resize(this.engine.viewport);

    // A configurator is always orbitable, not only under `?debug`
    const orbit = rig.enableOrbitControls(this.engine.canvas);
    orbit.zoomSpeed = zoomSpeed;
    orbit.target.copy(rig.target);
    orbit.update();
  }

  private setupDebugGui(): void {
    const gui = this.engine.debugGui;
    if (!gui) return;

    const folder = gui.addFolder('05 · Cymbal', true);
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

  update(ctx: FrameContext): void {
    this.backend.cameraRig.update(ctx.dt, this.engine.input);
  }

  dispose(): void {
    this.backend.scene.remove(this.root);
    this.root.clear();
    this.backend.scene.background = null;
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
