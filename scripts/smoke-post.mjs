#!/usr/bin/env node
/**
 * Live WebGPU & WebGL2 smoke test across every custom PostStack pass and debug view.
 * Verifies 0 console errors, 0 WGSL validation errors, clean non-blank frames and the graphics API in use
 * across SMAA, Custom TRAA, Custom FXAA Lottes, Karis Pyramid Bloom, 512^2 SRAM 2D FFT Bloom,
 * Lens Flare, 2-Pass Bokeh, 0-Mat4 GTAO, Debug Views, and WebGL2 fallback.
 */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const CASES = [
  { id: 'default-smaa-pyramid', query: 'aa=smaa&bloom=pyramid&tonemap=agx' },
  { id: 'traa-fft-aces', query: 'aa=taa&bloom=fft&tonemap=aces' },
  { id: 'fxaa-lottes-neutral', query: 'aa=fxaa&bloom=pyramid&tonemap=neutral' },
  { id: 'all-fx-flare-bokeh-gtao', query: 'aa=smaa&bloom=pyramid&flare=1&bokeh=1&gtao=1' },
  { id: 'fft-flare-extended-margin', query: 'aa=smaa&bloom=fft&flare=1' },
  { id: 'debug-normal', query: 'debugView=normal' },
  { id: 'debug-depth', query: 'debugView=depth' },
  { id: 'webgl2-fallback', query: 'backend=webgl&bloom=fft&aa=smaa', api: 'webgl2' },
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

  for (const { id, query, api: expectedApi = 'webgpu' } of CASES) {
    const start = performance.now();
    await browser.open(`${serverUrl(server)}?fixTime=2.5&hideUi&dpr=1&${query}`);
    await browser.waitReady();
    const { length: bytes } = await browser.screenshot();
    const api = await browser.graphicsApi();
    const problems = [...browser.errors];
    if (bytes <= 6000) problems.push('Blank frame');
    if (api !== expectedApi) problems.push(`Expected ${expectedApi}, the canvas uses ${api}`);

    const ms = Math.round(performance.now() - start);
    const info = `${id.padEnd(26)} (${api}, ${ms} ms, ${(bytes / 1024).toFixed(1)} KB)`;
    if (problems.length > 0) failed++;
    console.log(`  ${problems.length > 0 ? 'FAIL' : 'PASS'}  ${info}`);
    for (const problem of problems) console.error(`        -> ${problem}`);
  }
  console.log(`\n[smoke:post] ${CASES.length - failed}/${CASES.length} configurations passed.`);
} catch (err) {
  failed++;
  console.error('[smoke:post] ERROR:', err);
} finally {
  await browser?.close();
  await server.close();
}
process.exit(failed === 0 ? 0 : 1);
