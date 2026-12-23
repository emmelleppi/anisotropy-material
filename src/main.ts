import './styles/main.css';
import { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import { ConfiguratorStore } from '@configurator/ConfiguratorStore';
import { specFromQuery, specToQuery } from '@configurator/urlState';
import { Engine } from '@core/Engine';
import { CymbalScene } from '@scenes/CymbalScene';
import { SCENE_CONFIG } from '@scenes/sceneConfig';
import { ConfiguratorPanel } from './ui/ConfiguratorPanel';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('app-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('[main] Missing #app-canvas element.');
  }

  const preloader = document.getElementById('preloader');
  const preloaderFill = document.getElementById('preloader-fill');
  const preloaderLabel = document.getElementById('preloader-label');

  const backend = new ThreeWebGPUBackend();
  // Khronos PBR Neutral keeps the hue of the alloy in the highlights, where AgX would wash it out
  // The instrument requests media playback only on a hit or an explicit unmute.
  const engine = new Engine({
    canvas,
    backend,
    autoUnlockAudio: false,
    settings: { toneMapMode: 'neutral' },
  });
  // The cymbal lives in the query string, so any configuration is a shareable link
  const store = new ConfiguratorStore(specFromQuery(window.location.search));
  store.onChange.add((spec) => {
    const query = specToQuery(spec, window.location.search);
    window.history.replaceState(null, '', `${window.location.pathname}${query}`);
  });
  const scene = new CymbalScene(engine, backend, store);
  const neural = new URLSearchParams(location.search).get('sound') === 'neural';
  scene.setNeural(neural);

  let panel: ConfiguratorPanel | null = null;
  if (engine.settings.hideUi) {
    document.querySelector<HTMLElement>('.overlay-hint')?.style.setProperty('display', 'none');
  } else {
    panel = new ConfiguratorPanel(document.body, store, {
      views: Object.keys(SCENE_CONFIG.camera.views),
      onView: (name) => scene.setView(name),
      onLayout: (x, y) => scene.setFrameShift(x, y),
      onToggleMute: () => engine.audio.toggleMute(),
      neural,
      onNeural: (enabled) => {
        scene.setNeural(enabled);
        const url = new URL(location.href);
        if (enabled) url.searchParams.set('sound', 'neural');
        else url.searchParams.delete('sound');
        history.replaceState(null, '', url);
      },
      onCompare: (saved, savedNeural, side, zone, match) =>
        scene.compare(saved, savedNeural, side, zone, match),
      onStopComparison: () => scene.stopComparison(),
      strikeVelocity: scene.strikeVelocity,
      onVelocity: (value) => {
        scene.strikeVelocity = value;
      },
    });
    // The look-dev pane sits on the right: keep the two apart
    if (engine.settings.debug) document.body.classList.add('is-debug');
  }

  engine.onLoadProgress.add((progress) => {
    const pct = Math.round(progress * 100);
    if (preloaderFill) preloaderFill.style.transform = `scaleX(${progress})`;
    if (preloaderLabel) preloaderLabel.textContent = `${pct}%`;
  });

  if (engine.settings.skipIntro && preloader) {
    preloader.style.transition = 'none';
  }

  engine.onReady.add(() => {
    preloader?.setAttribute('data-state', 'ready');
  });

  await engine.boot(scene);

  // Clean HMR disposal in Vite dev
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      panel?.dispose();
      engine.dispose();
      store.dispose();
    });
  }
}

void bootstrap();
