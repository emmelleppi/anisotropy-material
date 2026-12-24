import type { LoadedGltfAsset } from '@backends/three-webgpu/GltfLoader';
import type { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import { DEFAULT_SOUND, type SoundEngine } from '@configurator/acousticMatch';
import { deriveAcoustics, type StrikeZone } from '@configurator/acoustics';
import type { ConfiguratorStore } from '@configurator/ConfiguratorStore';
import {
  type CymbalSpec,
  fieldsDiffer,
  HAMMER_FIELDS,
  MAX_SEED,
  SHAPE_FIELDS,
} from '@configurator/CymbalSpec';
import {
  ALLOYS,
  BELL_SHAPES,
  FINISHES,
  HAMMER_PATTERNS,
  LATHE_COVERAGES,
  LATHE_STYLES,
  SELECTABLE_TYPES,
  WEIGHT_CLASSES,
} from '@configurator/catalog';
import { generateHammerBlows, type HammerBlows, hammerDepthOf } from '@configurator/hammering';
import { type CymbalShape, deriveShape } from '@configurator/profile';
import { deriveSurface } from '@configurator/surface';
import type { Engine } from '@core/Engine';
import type { FrameContext, SceneController } from '@core/Types';
import * as THREE from 'three/webgpu';
import { CymbalVoice } from '../audio/CymbalVoice';
import { type Backdrop, createBackdrop } from './cymbal/backdrop';
import { createStudioFloor, type StudioFloor } from './cymbal/floor';
import { CymbalMesh, createCymbalGeometry } from './cymbal/geometry';
import { HammerBake } from './cymbal/hammerBake';
import { type CymbalMaterial, createCymbalMaterial } from './cymbal/material';
import { type CymbalMount, createCymbalMount } from './cymbal/mount';
import { StrikeMotion } from './cymbal/strikeMotion';
import { SCENE_CONFIG } from './sceneConfig';

/** Data maps from the offline surface and stand bakes. */
const SURFACE_MAPS = ['lathe', 'metal-detail', 'felt', 'prints', 'wear', 'hardware'] as const;
/** Studio rendered and prefiltered by `scripts/assets/bake_studio_env.py` */
const ENV_MAP = 'studio-env';
/** Stand modelled by `scripts/assets/build_stand.py`, in `public/models/` */
const STAND_MODEL = 'stand';

const _axis = new THREE.Vector3();
const _local = new THREE.Vector3();

const listOptions = (labels: Record<string, string | { label: string }>): Record<string, string> =>
  Object.fromEntries(Object.entries(labels).map(([id, v]) => [typeof v === 'string' ? v : v.label, id]));

/**
 * Orbitable cymbal viewer. The `ConfiguratorStore` spec drives everything:
 * - shape fields rebuild the solid of revolution
 * - hammering fields re-stamp the height map
 * - every other field only moves uniforms of the custom `NodeMaterial`
 * The materials share a prefiltered studio without runtime lights.
 *
 * Clicking the cymbal strikes it: the zone hit (bell, bow or edge) picks the sound, synthesised
 * from the same spec, and the cymbal sways on its mount.
 */
export class CymbalScene implements SceneController {
  private readonly engine: Engine;
  private readonly backend: ThreeWebGPUBackend;
  private readonly store: ConfiguratorStore;

  private readonly root = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private surface: CymbalMaterial | null = null;
  /** Stand hardware: it stays still while the cymbal sways on it */
  private mount: CymbalMount | null = null;
  private floor: StudioFloor | null = null;
  private standAsset: LoadedGltfAsset | null = null;
  private hammerBake: HammerBake | null = null;
  private shape: CymbalShape;
  private blows: HammerBlows;
  /** The height map is re-stamped inside the frame, right before the scene is drawn */
  private hammerDirty = true;
  private unsubscribe: (() => void) | null = null;

  private voice: CymbalVoice | null = null;
  strikeVelocity: number = SCENE_CONFIG.strike.velocity;
  private soundEngine: SoundEngine = DEFAULT_SOUND;
  private readonly pickTargets: THREE.Object3D[] = [];
  private unsubscribeClick: (() => void) | null = null;
  private readonly motion = new StrikeMotion();
  private backdrop: Backdrop | null = null;
  private readonly surfaceMaps: THREE.Texture[] = [];
  private frameShiftX = 0;
  private frameShiftY = 0;
  private currentView = 'hero';

  constructor(engine: Engine, backend: ThreeWebGPUBackend, store: ConfiguratorStore) {
    this.engine = engine;
    this.backend = backend;
    this.store = store;
    this.shape = deriveShape(store.spec);
    this.blows = generateHammerBlows(store.spec, this.shape);
  }

  preInit(): void {
    // Keep the modal instrument playable if the recording download fails.
    this.engine.assets.queue({
      id: 'residuals',
      load: async (signal) => {
        try {
          const response = await fetch(`${this.engine.settings.assetsBaseUrl}audio/residuals.bin?v=2`, {
            signal,
          });
          return response.ok ? await response.arrayBuffer() : undefined;
        } catch {
          signal?.throwIfAborted();
          return undefined;
        }
      },
    });
    this.engine.assets.queueImageBitmap(
      'blue-noise',
      `${this.engine.settings.assetsBaseUrl}textures/blue-noise.png`,
      { premultiplyAlpha: 'none', colorSpaceConversion: 'none' },
      1
    );
    this.backend.queueGltf(
      this.engine.assets,
      STAND_MODEL,
      `${this.engine.settings.assetsBaseUrl}models/${STAND_MODEL}.glb`
    );
    for (const id of [...SURFACE_MAPS, ENV_MAP]) {
      this.engine.assets.queueImageBitmap(
        id,
        `${this.engine.settings.assetsBaseUrl}textures/${id}.png`,
        { premultiplyAlpha: 'none', colorSpaceConversion: 'none' },
        1
      );
    }
  }

  /** The studio atlas: its levels are laid out by hand, so no mips and no wrapping. */
  private createEnvMap(): THREE.Texture {
    const map = new THREE.Texture(this.engine.assets.get<ImageBitmap>(ENV_MAP));
    map.colorSpace = THREE.NoColorSpace;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.wrapT = THREE.ClampToEdgeWrapping;
    map.minFilter = THREE.LinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = false;
    map.flipY = false;
    map.needsUpdate = true;
    this.surfaceMaps.push(map);
    return map;
  }

  /** A mip-mapped data texture from an offline bake. */
  private createSurfaceMap(id: (typeof SURFACE_MAPS)[number]): THREE.Texture {
    const map = new THREE.Texture(this.engine.assets.get<ImageBitmap>(id));
    map.colorSpace = THREE.NoColorSpace;
    map.wrapS = map.wrapT =
      id === 'felt' || id === 'hardware' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = true;
    map.flipY = false;
    // Lathing is seen at grazing angles most of the time
    map.anisotropy = this.backend.renderer.getMaxAnisotropy();
    map.needsUpdate = true;
    this.surfaceMaps.push(map);
    return map;
  }

  init(): void {
    if (this.engine.assets.has('blue-noise')) {
      this.backend.setBlueNoiseBitmap(this.engine.assets.get<ImageBitmap>('blue-noise'));
    }

    const mobile = this.engine.capabilities.isMobile;
    this.hammerBake = new HammerBake(
      mobile ? SCENE_CONFIG.cymbal.mobileHammerMap : SCENE_CONFIG.cymbal.desktopHammerMap,
      this.backend.renderer.getMaxAnisotropy()
    );
    const envMap = this.createEnvMap();
    const wearMap = this.createSurfaceMap('wear');
    this.surface = createCymbalMaterial({
      hammerMap: this.hammerBake.target.texture,
      hammerTexel: this.hammerBake.texel,
      latheMap: this.createSurfaceMap('lathe'),
      detailMap: this.createSurfaceMap('metal-detail'),
      printMap: this.createSurfaceMap('prints'),
      wearMap,
      envMap,
    });
    this.standAsset = this.engine.assets.get<LoadedGltfAsset>(STAND_MODEL);
    this.mount = createCymbalMount(
      envMap,
      this.standAsset.scene,
      this.shape,
      this.createSurfaceMap('felt'),
      this.createSurfaceMap('hardware')
    );
    this.mount.setGain(SCENE_CONFIG.studio.gain);
    this.backend.scene.add(this.mount.group);
    this.floor = createStudioFloor(envMap, this.shape.radius);
    this.floor.setGain(SCENE_CONFIG.studio.gain);
    this.backend.scene.add(this.floor.mesh);
    this.surface.setLook(
      SCENE_CONFIG.studio.gain,
      SCENE_CONFIG.cymbal.hammerRelief,
      SCENE_CONFIG.cymbal.tonalBands,
      SCENE_CONFIG.cymbal.undulation
    );
    this.applySurface();
    this.bakeHammering();

    this.mesh = new CymbalMesh(this.buildGeometry(), this.surface.material, this.motion.bend);
    this.root.add(this.mesh);
    this.pickTargets.push(this.mesh);

    this.voice = new CymbalVoice(
      this.engine.audio,
      this.engine.assets.get<ArrayBuffer | undefined>('residuals')
    );
    this.voice.setModel(deriveAcoustics(this.store.spec, this.shape, this.blows));
    this.voice.setEngine(this.soundEngine);
    this.engine.audio.enableProceduralReverb({ decaySec: 1.1, wetGain: 0.5 });
    this.unsubscribeClick = this.engine.input.onClick.add(() => this.handleClick());
    this.unsubscribe = this.store.onChange.add((spec, previous) => this.handleChange(spec, previous));

    this.backend.defaultPostProfile.blend(SCENE_CONFIG.postProfile, 1);
    this.backdrop = createBackdrop(SCENE_CONFIG.backdrop);
    this.backend.scene.backgroundNode = this.backdrop.node;
    this.backend.scene.add(this.root);

    this.setupCamera();
    this.setupDebugGui();
  }

  private buildGeometry(): THREE.BufferGeometry {
    // The local origin is at rim height. Rock about the mounting hole on the stand.
    this.root.pivot = new THREE.Vector3(0, this.shape.height(this.shape.holeRadius), 0);
    const detail = this.engine.capabilities.isMobile
      ? SCENE_CONFIG.cymbal.mobileDetail
      : SCENE_CONFIG.cymbal.desktopDetail;
    return createCymbalGeometry(this.shape, detail);
  }

  private applySurface(): void {
    const surface = deriveSurface(this.store.spec);
    this.surface?.setSurface(surface, this.store.spec.hammerSeed);
    this.mount?.setSurface(surface);
    this.surface?.setDimensions(this.shape.radius, this.shape.bellRadius, this.blows.maxDepth);
  }

  private bakeHammering(): void {
    this.hammerBake?.render(this.backend.renderer, this.blows, this.shape.radius);
    this.hammerDirty = false;
  }

  /** Runs on configuration changes only, never per frame. Does the least work the change needs. */
  private handleChange(spec: CymbalSpec, previous: CymbalSpec): void {
    const shapeChanged = fieldsDiffer(spec, previous, SHAPE_FIELDS);
    if (shapeChanged || spec.alloy !== previous.alloy) {
      this.motion.clear();
      const previousRadius = this.shape.radius;
      this.shape = deriveShape(spec);
      if (this.currentView !== 'stand' && this.shape.radius !== previousRadius) {
        // Keep the user's orbit and relative zoom when changing diameter.
        const ratio = this.shape.radius / previousRadius;
        const rig = this.backend.cameraRig;
        const orbit = rig.enableOrbitControls(this.engine.canvas);
        rig.camera.position.multiplyScalar(ratio);
        orbit.target.multiplyScalar(ratio);
        orbit.update();
      }
      if (this.mesh) {
        this.mesh.geometry.dispose();
        this.mesh.geometry = this.buildGeometry();
      }
      this.mount?.setShape(this.shape);
      this.floor?.setCymbalRadius(this.shape.radius);
    }
    if (shapeChanged || fieldsDiffer(spec, previous, HAMMER_FIELDS)) {
      this.blows = generateHammerBlows(spec, this.shape);
      this.hammerDirty = true;
    } else if (spec.hammerDepth !== previous.hammerDepth) {
      // Depth only rescales the stamped map
      this.blows.maxDepth = hammerDepthOf(spec);
    }
    this.applySurface();
    this.voice?.setModel(deriveAcoustics(spec, this.shape, this.blows));
    this.backend.resetTemporalHistory();
  }

  setSoundEngine(engine: SoundEngine): void {
    this.soundEngine = engine;
    this.voice?.setEngine(engine);
  }

  compare(
    saved: CymbalSpec,
    savedEngine: SoundEngine,
    side: 'A' | 'B',
    zone: StrikeZone,
    match: boolean
  ): void {
    this.voice?.compare(
      deriveAcoustics(saved, deriveShape(saved)),
      savedEngine,
      side,
      zone,
      this.strikeVelocity,
      match
    );
  }

  stopComparison(): void {
    this.voice?.stopComparison();
  }

  private handleClick(): void {
    const input = this.engine.input;
    // Clicks on the UI above the canvas are not strikes
    if (document.elementFromPoint(input.pixel.x, input.pixel.y) !== this.engine.canvas) return;
    const hit = this.backend.picker.pick(input, this.pickTargets, false);
    if (!hit || !this.mesh) return;

    _local.copy(hit.point);
    this.mesh.worldToLocal(_local);
    const r = Math.hypot(_local.x, _local.z);
    const { strike } = SCENE_CONFIG;
    const zone: StrikeZone =
      r < this.shape.bellRadius ? 'bell' : r > this.shape.radius * strike.edgeStart ? 'edge' : 'bow';
    // The face normal is in mesh space, even when the cymbal is tilted.
    const underside = (hit.face?.normal.y ?? 1) < 0;
    const angle = Math.atan2(_local.z, _local.x);
    this.voice?.strike(zone, this.strikeVelocity, r / this.shape.radius, angle, underside);
    if (!this.engine.motion.prefersReducedMotion) {
      this.motion.hit(this.shape, r, angle, this.strikeVelocity, underside);
    }
  }

  private updateMotion(dt: number): void {
    if (this.engine.motion.prefersReducedMotion) this.motion.clear();
    else this.motion.advance(dt);
    this.surface?.setBend(this.motion.bend);
    const { x, z } = this.motion.tilt;
    const angle = Math.hypot(x, z);
    if (angle > 1e-7) {
      _axis.set(z / angle, 0, -x / angle);
      this.root.quaternion.setFromAxisAngle(_axis, Math.min(angle, 1.6 * SCENE_CONFIG.strike.swayAngle));
    } else this.root.quaternion.identity();
    this.mount?.setTilt(this.root.quaternion);
  }

  private setupCamera(): void {
    const rig = this.backend.cameraRig;
    const { fov, zoomSpeed, near, far, minDistance, maxDistance, views } = SCENE_CONFIG.camera;
    const requested = new URLSearchParams(window.location.search).get('view') ?? '';

    rig.camera.near = near;
    rig.camera.far = far;
    rig.baseFov = fov;
    rig.resize(this.engine.viewport);

    // A configurator is always orbitable, not only under `?debug`
    const orbit = rig.enableOrbitControls(this.engine.canvas);
    orbit.zoomSpeed = zoomSpeed;
    orbit.minDistance = minDistance;
    orbit.maxDistance = maxDistance;
    this.setView(requested in views ? requested : 'hero');
  }

  /**
   * Shifts the picture so the cymbal sits in the middle of the area the UI leaves free.
   * `x` and `y` are the offset of that area's centre from the centre of the viewport, in CSS pixels.
   */
  setFrameShift(x: number, y: number): void {
    this.frameShiftX = x;
    this.frameShiftY = y;
    this.applyFrameShift();
  }

  resize(): void {
    this.applyFrameShift();
  }

  private applyFrameShift(): void {
    const { cssWidth, cssHeight } = this.engine.viewport;
    const camera = this.backend.cameraRig.camera;
    // Fit the initial framing into the area free of controls. Use the actual lens
    // angle because the rig limits vertical FOV on very tall screens. Orbit zoom
    // still changes the camera distance independently of this projection scale.
    const availableWidth = cssWidth - Math.abs(this.frameShiftX) * 2;
    const availableHeight = cssHeight - Math.abs(this.frameShiftY) * 2;
    const lens = Math.tan((camera.fov * Math.PI) / 360);
    const referenceHeight = (cssHeight * Math.tan((SCENE_CONFIG.camera.fov * Math.PI) / 360)) / lens;
    if (this.currentView === 'stand') {
      camera.zoom = Math.min(cssHeight, availableHeight, availableWidth * 1.65) / referenceHeight;
    } else if (this.currentView === 'bell' || this.currentView === 'edge') {
      camera.zoom = Math.min(1, availableHeight / referenceHeight);
    } else {
      const width = this.currentView === 'hero' ? 1.05 : 0.96;
      const height = this.currentView === 'top' ? 0.84 : 0.76;
      camera.zoom = Math.min(
        1,
        (availableWidth * 0.89) / (referenceHeight * width),
        (availableHeight * 0.92) / (referenceHeight * height)
      );
    }
    if (this.frameShiftX === 0 && this.frameShiftY === 0) camera.clearViewOffset();
    else
      camera.setViewOffset(
        cssWidth,
        cssHeight,
        -this.frameShiftX,
        -this.frameShiftY,
        cssWidth,
        cssHeight
      );
    // The glow of the backdrop stays behind the cymbal
    this.backdrop?.setFrame(
      0.5 + this.frameShiftX / cssWidth,
      0.5 + this.frameShiftY / cssHeight,
      cssWidth / cssHeight
    );
    this.backend.resetTemporalHistory();
  }

  /** Moves the camera to one of the named views of `SCENE_CONFIG.camera.views`; unknown names are ignored. */
  setView(name: string): void {
    const { views } = SCENE_CONFIG.camera;
    if (!(name in views)) return;
    const view = views[name as keyof typeof views];
    const rig = this.backend.cameraRig;
    // The tripod has a fixed height, even under a small splash.
    const scale = name === 'stand' ? 0.2286 : this.shape.radius;
    rig.target.set(view.target[0], view.target[1], view.target[2]).multiplyScalar(scale);
    rig.basePosition
      .set(view.position[0], view.position[1], view.position[2])
      .multiplyScalar(scale)
      .add(rig.target);
    rig.camera.position.copy(rig.basePosition);
    rig.camera.lookAt(rig.target);
    const orbit = rig.enableOrbitControls(this.engine.canvas);
    orbit.target.copy(rig.target);
    orbit.update();
    this.currentView = name;
    this.applyFrameShift();
  }

  private setupDebugGui(): void {
    const gui = this.engine.debugGui;
    if (!gui) return;
    const shapeFolder = gui.addFolder('05 · Shape', true);
    const metalFolder = gui.addFolder('06 · Metalwork', true);
    if (!shapeFolder || !metalFolder) return;

    const state: CymbalSpec = { ...this.store.spec };
    const info = { mass: '', thickness: '', blows: '' };
    const describe = (): void => {
      const s = this.shape;
      info.mass = `${Math.round(s.mass * 1000)} g`;
      info.thickness = `${(s.centerThickness * 1000).toFixed(2)} → ${(s.edgeThickness * 1000).toFixed(2)} mm`;
      info.blows = `${this.blows.count}`;
    };
    describe();

    type Folder = NonNullable<typeof shapeFolder>;
    const bind = <K extends keyof CymbalSpec>(
      folder: Folder,
      key: K,
      params: Record<string, unknown>
    ): void => {
      folder.addBinding(state, key, params).on('change', (ev) => {
        this.store.update({ [key]: ev.value } as Partial<CymbalSpec>);
      });
    };
    const slider = { min: 0, max: 1, step: 0.01 };

    bind(shapeFolder, 'type', { label: 'Type', options: listOptions(SELECTABLE_TYPES) });
    bind(shapeFolder, 'diameter', { label: 'Diameter (in)', min: 6, max: 24, step: 1 });
    bind(shapeFolder, 'weight', { label: 'Weight', options: listOptions(WEIGHT_CLASSES) });
    bind(shapeFolder, 'bellShape', { label: 'Bell', options: listOptions(BELL_SHAPES) });
    bind(shapeFolder, 'bellSize', { label: 'Bell Size', ...slider });
    bind(shapeFolder, 'bellHeight', { label: 'Bell Height', ...slider });
    bind(shapeFolder, 'profile', { label: 'Profile', ...slider });
    bind(shapeFolder, 'taper', { label: 'Taper', ...slider });
    shapeFolder.addBinding(info, 'mass', { label: 'Mass', readonly: true });
    shapeFolder.addBinding(info, 'thickness', { label: 'Thickness', readonly: true });

    bind(metalFolder, 'alloy', { label: 'Alloy', options: listOptions(ALLOYS) });
    bind(metalFolder, 'hammerPattern', { label: 'Hammering', options: listOptions(HAMMER_PATTERNS) });
    bind(metalFolder, 'hammerDensity', { label: 'Hammer Density', ...slider });
    bind(metalFolder, 'hammerSize', { label: 'Hammer Size', ...slider });
    bind(metalFolder, 'hammerDepth', { label: 'Hammer Depth', ...slider });
    bind(metalFolder, 'hammerBell', { label: 'Hammer Bell' });
    bind(metalFolder, 'hammerSeed', { label: 'Hammer Seed', min: 0, max: MAX_SEED, step: 1 });
    metalFolder.addBinding(info, 'blows', { label: 'Blows', readonly: true });
    bind(metalFolder, 'latheTop', { label: 'Lathe Top', options: listOptions(LATHE_STYLES) });
    bind(metalFolder, 'latheBottom', { label: 'Lathe Bottom', options: listOptions(LATHE_STYLES) });
    bind(metalFolder, 'latheCoverage', {
      label: 'Lathe Coverage',
      options: listOptions(LATHE_COVERAGES),
    });
    bind(metalFolder, 'latheRawBell', { label: 'Raw Bell' });
    bind(metalFolder, 'finish', { label: 'Finish', options: listOptions(FINISHES) });

    // Look-dev values, saved in look presets and frozen into `sceneConfig.ts` once approved
    const lookFolder = gui.addFolder('07 · Studio Look', true);
    if (lookFolder) {
      const look = {
        studioGain: SCENE_CONFIG.studio.gain as number,
        hammerRelief: SCENE_CONFIG.cymbal.hammerRelief as number,
        tonalBands: SCENE_CONFIG.cymbal.tonalBands as number,
        undulation: SCENE_CONFIG.cymbal.undulation as number,
      };
      gui.sceneLooks.cymbal = look;
      const applyLook = (): void => {
        this.surface?.setLook(look.studioGain, look.hammerRelief, look.tonalBands, look.undulation);
        this.mount?.setGain(look.studioGain);
        this.floor?.setGain(look.studioGain);
      };
      lookFolder
        .addBinding(look, 'studioGain', { label: 'Studio Gain', min: 0, max: 4, step: 0.01 })
        .on('change', applyLook);
      lookFolder
        .addBinding(look, 'hammerRelief', { label: 'Hammer Relief', min: 0, max: 3, step: 0.01 })
        .on('change', applyLook);
      lookFolder
        .addBinding(look, 'tonalBands', { label: 'Tonal Bands', min: 0, max: 2, step: 0.01 })
        .on('change', applyLook);
      lookFolder
        .addBinding(look, 'undulation', { label: 'Undulation', min: 0, max: 3, step: 0.01 })
        .on('change', applyLook);
    }

    // The store clamps values and resets the shape on a type change: mirror it back into the panel
    this.store.onChange.add((spec) => {
      Object.assign(state, spec);
      describe();
      gui.instance?.refresh();
    });
  }

  update(ctx: FrameContext): void {
    if (this.hammerDirty) this.bakeHammering();
    this.updateMotion(ctx.dt);
    this.backend.cameraRig.update(ctx.dt, this.engine.input);
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeClick?.();
    this.unsubscribeClick = null;
    this.voice?.dispose();
    this.voice = null;
    this.pickTargets.length = 0;
    this.mesh?.geometry.dispose();
    this.mesh = null;
    this.surface?.material.dispose();
    this.surface = null;
    if (this.mount) {
      this.backend.scene.remove(this.mount.group);
      this.mount.dispose();
      this.mount = null;
      this.standAsset?.dispose();
      this.standAsset = null;
    }
    if (this.floor) {
      this.backend.scene.remove(this.floor.mesh);
      this.floor.dispose();
      this.floor = null;
    }
    this.hammerBake?.dispose();
    this.hammerBake = null;
    this.backend.scene.remove(this.root);
    this.root.clear();
    for (const map of this.surfaceMaps) map.dispose();
    this.surfaceMaps.length = 0;
    this.backend.scene.backgroundNode = null;
    this.backdrop = null;
  }
}
