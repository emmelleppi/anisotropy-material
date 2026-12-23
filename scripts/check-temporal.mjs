#!/usr/bin/env node
/**
 * Temporal stability of the TRAA with its history active. Goldens use a fixed clock and one still frame,
 * so they cannot see flicker or ghosting. This check drives the engine clock frame by frame:
 * - still: the pose is frozen while jitter and history keep running; consecutive frames must match
 * - motion: a frame taken while moving must match the same pose once the history has converged
 * The SMAA case has no history: it proves that the scene really holds its pose when the clock stops.
 * Pixels are read from the canvas right after each engine frame, before any browser scaling or UI.
 */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const json = process.argv.includes('--json');
const WINDOW = 16; // frame pairs: two jitter cycles

/**
 * Luminance limits in 8-bit steps, tuned on the demo scene: healthy TRAA measures 2.8 still and 7.6 moving.
 * Jitter left in the motion vectors gives 11.9 still, a missing `positionPrevious` 4.0 still and a missing
 * or mirrored reprojection 11.6 or more moving. Measure again after replacing the scene
 * or its background: more contrast raises every value.
 */
const REFERENCE = { still: 1, motion: 1, unstable: 0.001 };
const TRAA = { still: 3.4, motion: 9.8, unstable: 0.017 };

const CASES = [
  { id: 'smaa-reference', query: 'aa=smaa', api: 'webgpu', limits: REFERENCE },
  { id: 'traa', query: 'aa=taa', api: 'webgpu', history: true, limits: TRAA },
  { id: 'traa-gtao', query: 'aa=taa&gtao=1', api: 'webgpu', history: true, limits: TRAA },
  // History writes are only visible to the probe on WebGPU.
  { id: 'traa-webgl2', query: 'aa=taa&backend=webgl', api: 'webgl2', limits: TRAA },
];

const server = await createServer({
  root: ROOT,
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'silent',
});
let browser;
let failed = 0;
try {
  await server.listen();
  browser = await launchBrowser({ width: 960, height: 540 });
  await browser.addInitScript(instrumentPage);
  for (const c of CASES) {
    await browser.open(`${serverUrl(server)}?hideUi&dpr=1&skipIntro&size=22&grams=2012&${c.query}`);
    await browser.waitReady();
    const result = await browser.evaluate(measure, WINDOW);
    const problems = [...browser.errors, ...judge(result, await browser.graphicsApi(), c)];
    if (problems.length > 0) failed++;

    if (json) {
      console.log(JSON.stringify({ id: c.id, ok: problems.length === 0, ...result, problems }));
      continue;
    }
    const { still, motion } = result;
    console.log(
      `  ${problems.length > 0 ? 'FAIL' : 'PASS'}  ${c.id.padEnd(16)}` +
        ` still ${still.rms.toFixed(2)} rms, ${(100 * still.unstable).toFixed(2)}% unstable` +
        ` · motion ${motion.rms.toFixed(2)} rms`
    );
    for (const problem of problems) console.error(`        -> ${problem}`);
  }
  if (!json) console.log(`\n[check:temporal] ${CASES.length - failed}/${CASES.length} passed.`);
} catch (err) {
  failed++;
  console.error('[check:temporal] ERROR:', err);
} finally {
  await browser?.close();
  await server.close();
}
process.exit(failed ? 1 : 0);

function judge({ size, writes, alternating, still, motion, moved }, api, c) {
  const problems = [];
  if (`${size}` !== '960,540') problems.push(`Unexpected canvas size ${size}`);
  if (api !== c.api) problems.push(`Expected ${c.api}, the canvas uses ${api}`);
  if (moved < 5) problems.push(`The scene barely moves (${moved.toFixed(2)} rms): motion is not tested`);
  if (c.history && !(writes === WINDOW + 1 && alternating)) {
    problems.push(
      `History inactive: ${writes} writes in ${WINDOW + 1} frames, alternating ${alternating}`
    );
  }
  if (still.rms > c.limits.still || still.unstable > c.limits.unstable) {
    problems.push(
      `Flicker on a frozen pose (limits ${c.limits.still} rms, ${100 * c.limits.unstable}%)`
    );
  }
  if (motion.rms > c.limits.motion) {
    problems.push(`Moving frame differs from its settled pose (limit ${c.limits.motion} rms)`);
  }
  return problems;
}

/** Runs before the app: replaces the animation clock and records which history texture each frame writes. */
function instrumentPage() {
  const probe = { step: 1000 / 60, time: 0, writes: [], onFrame: null };
  window.temporalProbe = probe;

  let submits = 0;
  if (typeof GPUDevice !== 'undefined') {
    const labels = new WeakMap();
    const { createView } = GPUTexture.prototype;
    GPUTexture.prototype.createView = function (...args) {
      const view = createView.apply(this, args);
      labels.set(view, this.label);
      return view;
    };
    const { beginRenderPass } = GPUCommandEncoder.prototype;
    GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
      for (const attachment of descriptor.colorAttachments) {
        const label = labels.get(attachment?.view);
        if (label?.startsWith('Post.TRAA.')) probe.writes.push(label);
      }
      return beginRenderPass.call(this, descriptor);
    };
    const { submit } = GPUQueue.prototype;
    GPUQueue.prototype.submit = function (commands) {
      submits++;
      return submit.call(this, commands);
    };
  }
  const { drawElements } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.drawElements = function (...args) {
    submits++;
    return drawElements.apply(this, args);
  };

  const raf = window.requestAnimationFrame.bind(window);
  let lastFrame = 0;
  window.requestAnimationFrame = (callback) =>
    raf((now) => {
      if (now !== lastFrame) probe.time += probe.step;
      lastFrame = now;
      const before = submits;
      callback(probe.time);
      if (submits !== before) probe.onFrame?.(); // the engine has just rendered
    });
}

/** Runs in the page. */
async function measure(WINDOW) {
  const probe = window.temporalProbe;
  const canvas = document.querySelector('canvas');
  const { width, height } = canvas;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });

  const frames = async (count) => {
    for (let i = 0; i < count; i++) {
      await new Promise((resolve) => {
        probe.onFrame = resolve;
      });
    }
  };
  /** Luminance of the next engine frame, read in the same task that rendered it. */
  const capture = () =>
    new Promise((resolve) => {
      probe.onFrame = () => {
        probe.onFrame = null;
        context.drawImage(canvas, 0, 0);
        const { data } = context.getImageData(0, 0, width, height);
        const luma = new Float32Array(width * height);
        for (let i = 0; i < luma.length; i++) {
          luma[i] = (data[4 * i] + 2 * data[4 * i + 1] + data[4 * i + 2]) / 4;
        }
        resolve(luma);
      };
    });
  const compare = (a, b) => {
    let squares = 0;
    let unstable = 0;
    for (let i = 0; i < a.length; i++) {
      const delta = a[i] - b[i];
      squares += delta * delta;
      if (Math.abs(delta) > 10) unstable++;
    }
    return { rms: Math.sqrt(squares / a.length), unstable: unstable / a.length };
  };

  // Positive, so temporal passes keep running, but far below the precision of any pose.
  const FROZEN = 1e-7;
  const PLAYING = 1000 / 60;
  const SETTLE = 48;

  probe.step = FROZEN;
  await frames(SETTLE);
  probe.writes.length = 0;
  let previous = await capture();
  let rms = 0;
  let unstable = 0;
  for (let i = 0; i < WINDOW; i++) {
    const next = await capture();
    const delta = compare(previous, next);
    rms = Math.max(rms, delta.rms);
    unstable = Math.max(unstable, delta.unstable);
    previous = next;
  }
  const writes = probe.writes.slice();

  // The configurator stays still until struck. Hit the thin outer bow
  // and compare the moving rim with the exact same frozen deformation.
  const pointer = {
    clientX: width * 0.74,
    clientY: height / 2,
    pointerId: 1,
    isPrimary: true,
    bubbles: true,
  };
  for (const event of ['pointermove', 'pointerdown', 'pointerup'])
    canvas.dispatchEvent(new PointerEvent(event, pointer));
  probe.step = PLAYING;
  await frames(3);
  const live = await capture();
  probe.step = FROZEN;
  await frames(SETTLE);
  const settled = await capture();
  const motion = compare(live, settled);
  const moved = compare(previous, live);

  return {
    size: [width, height],
    writes: writes.length,
    alternating: writes.every((label, i) => i === 0 || label !== writes[i - 1]),
    still: { rms, unstable },
    motion,
    moved: moved.rms,
  };
}
