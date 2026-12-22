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
    args: ['--autoplay-policy=no-user-gesture-required'],
  });

  await browser.addInitScript(() => {
    window.__strikes = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const data = this.buffer.getChannelData(0);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < data.length; i++) {
        sum += Math.abs(data[i]) * ((i % 97) + 1);
        peak = Math.max(peak, Math.abs(data[i]));
      }
      window.__strikes.push({ seconds: this.buffer.duration, peak, print: Math.round(sum) });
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
  await browser.open(`${serverUrl(server)}?hideUi&dpr=1&view=top`);
  await browser.waitReady();

  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  assert.equal((await click(8, 8)).length, 0, 'A click on the background played a sound');

  // Walk outwards until the clicks stop landing on metal: that is the rim
  let rim = 0;
  for (let dx = 40; dx < cx; dx += 40) {
    if ((await click(cx + dx, cy)).length === 0) break;
    rim = dx;
  }
  assert.ok(rim >= 120, `Cymbal not found under the pointer (rim at ${rim}px)`);

  const [bell] = await click(cx + 6, cy + 6);
  const [bow] = await click(cx + rim * 0.5, cy);
  const [edge] = await click(cx + rim * 0.95, cy);
  for (const [name, strike] of Object.entries({ bell, bow, edge })) {
    assert.ok(strike, `${name}: no sound`);
    assert.ok(strike.seconds > 1, `${name}: ${strike.seconds}s long`);
    assert.ok(strike.peak > 0.3 && strike.peak <= 1, `${name}: peak ${strike.peak}`);
  }
  assert.equal(new Set([bell.print, bow.print, edge.print]).size, 3, 'Zones do not sound different');

  // A new configuration has a new sound
  await browser.open(`${serverUrl(server)}?hideUi&dpr=1&view=top&type=ride`);
  await browser.waitReady();
  const [rideBow] = await click(cx + rim * 0.5, cy);
  assert.ok(rideBow && rideBow.print !== bow.print, 'A ride sounds like the crash');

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
