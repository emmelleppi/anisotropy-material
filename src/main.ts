import './styles/main.css';
import { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import { Engine } from '@core/Engine';
import { CymbalScene } from '@scenes/CymbalScene';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('app-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('[main] Missing #app-canvas element.');
  }

  const preloader = document.getElementById('preloader');
  const preloaderFill = document.getElementById('preloader-fill');
  const preloaderLabel = document.getElementById('preloader-label');

  const backend = new ThreeWebGPUBackend();
  const engine = new Engine({ canvas, backend });
  const scene = new CymbalScene(engine, backend);

  if (engine.settings.hideUi) {
    document.querySelector<HTMLElement>('.overlay-hint')?.style.setProperty('display', 'none');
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
      engine.dispose();
    });
  }
}

void bootstrap();
