/**
 * Clicks the cymbal in headless Chrome and checks what reaches Web Audio:
 * a strike on the bell, the bow and the edge each start a different sound, a click on the
 * background starts none, and another cymbal type sounds different.
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1280;
const HEIGHT = 720;

let server;
let browser;
try {
  server = await createServer({
    root: ROOT,
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'silent',
  });
  await server.listen();
  browser = await launchBrowser({
    width: WIDTH,
    height: HEIGHT,
    args: ['--autoplay-policy=user-gesture-required'],
  });

  await browser.addInitScript(() => {
    window.__strikes = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.strike) {
        window.__underside = message.strike.underside;
        window.__engine = message.strike.engine;
        window.__zone = message.strike.zone;
      }
      return post.call(this, message, ...args);
    };
    // Measure the actual master output, including mute and browser suspension.
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (destination, ...args) {
      if (destination === this.context.destination) {
        window.__meter = this.context.createAnalyser();
        connect.call(this, window.__meter);
      }
      return connect.call(this, destination, ...args);
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const data = this.buffer.getChannelData(0);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        sum += Math.abs(data[i]) * ((i % 97) + 1);
        peak = Math.max(peak, Math.abs(data[i]));
      }
      window.__strikes.push({
        zone: window.__zone,
        state: this.context.state,
        seconds: this.buffer.duration,
        peak,
        print: Math.round(sum),
      });
      return start.apply(this, args);
    };
  });

  const click = (x, y) =>
    browser.evaluate(
      async (x, y) => {
        const canvas = document.querySelector('canvas');
        const before = window.__strikes.length;
        const init = { clientX: x, clientY: y, bubbles: true, pointerId: 1, isPrimary: true };
        canvas.dispatchEvent(new PointerEvent('pointermove', init));
        canvas.dispatchEvent(new PointerEvent('pointerdown', init));
        canvas.dispatchEvent(new PointerEvent('pointerup', init));
        // A strike not rendered yet is synthesised first
        await new Promise((r) => setTimeout(r, 900));
        return window.__strikes.slice(before);
      },
      x,
      y
    );

  // Top view: the cymbal is a disc centred on screen
  const sound = process.argv.includes('--neural') ? '&sound=neural' : '';
  await browser.open(`${serverUrl(server)}?hideUi&dpr=1&view=top${sound}`);
  await browser.waitReady();

  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  const tap = async (x, y) => {
    const before = await browser.evaluate(() => window.__strikes.length);
    await browser.tap(x, y);
    const result = await browser.evaluate(async (before) => {
      const deadline = performance.now() + 1800;
      const samples = new Float32Array(2048);
      while (performance.now() < deadline) {
        const meter = window.__meter;
        if (meter && window.__strikes.length > before && meter.context.state === 'running') {
          meter.getFloatTimeDomainData(samples);
          if (samples.some((value) => Math.abs(value) > 0.001)) {
            return window.__strikes.slice(before);
          }
        }
        await new Promise(requestAnimationFrame);
      }
      return [];
    }, before);
    assert.equal(result.length, 1, 'Expected one audible strike from the touch gesture');
    assert.equal(result[0].state, 'running', 'Strike started before Web Audio was running');
    return result[0];
  };
  await tap(cx + 100, cy);
  assert.equal(await browser.evaluate(() => window.__engine), sound ? 'neural' : 'predictive');
  assert.equal(await browser.evaluate(() => window.__underside), false);
  await browser.evaluate(() => window.__meter.context.suspend());
  await tap(cx + 100, cy);
  assert.equal((await click(8, 8)).length, 0, 'A click on the background played a sound');

  // Walk outwards until the clicks stop landing on metal: that is the rim
  let rim = 0;
  for (let dx = 40; dx < cx; dx += 40) {
    if ((await click(cx + dx, cy)).length === 0) break;
    rim = dx;
  }
  assert.ok(rim >= 120, `Cymbal not found under the pointer (rim at ${rim}px)`);

  // The hole is about 9 px across its radius, the felt 24 px and the bell
  // about 70 px. Test the exposed bronze even while the plate is swaying.
  assert.equal((await click(cx, cy)).length, 0, 'A click through the mounting hole played a sound');
  const [bell] = await click(cx + rim * 0.15, cy);
  const [bow] = await click(cx + rim * 0.5, cy);
  const [edge] = await click(cx + rim * 0.95, cy);
  for (const [name, strike] of Object.entries({ bell, bow, edge })) {
    assert.ok(strike, `${name}: no sound`);
    assert.equal(strike.zone, name);
    assert.ok(strike.seconds > 1, `${name}: ${strike.seconds}s long`);
    assert.ok(strike.peak > 0.3 && strike.peak <= 1, `${name}: peak ${strike.peak}`);
  }
  assert.equal(new Set([bell.print, bow.print, edge.print]).size, 3, 'Zones do not sound different');

  // A new configuration has a new sound
  await browser.open(`${serverUrl(server)}?hideUi&dpr=1&view=top&type=ride${sound}`);
  await browser.waitReady();
  const rideBow = await tap(cx + rim * 0.5, cy);
  assert.ok(rideBow && rideBow.print !== bow.print, 'A ride sounds like the crash');

  await browser.open(`${serverUrl(server)}?hideUi&dpr=1&view=under${sound}`);
  await browser.waitReady();
  await tap(cx + 100, cy);
  assert.equal(await browser.evaluate(() => window.__underside), true);

  assert.deepEqual(browser.errors, [], `Console errors:\n${browser.errors.join('\n')}`);
  console.log(
    `[check:strike] all passed · rim ${rim}px · bell/bow/edge/ride ${[bell, bow, edge, rideBow].map((s) => `${s.seconds.toFixed(1)}s`).join(' ')}`
  );
} catch (error) {
  console.error(`[check:strike] FAIL: ${error.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
}
