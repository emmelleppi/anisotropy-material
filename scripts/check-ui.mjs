/**
 * Drives the configurator panel in headless Chrome: its controls must change the cymbal and the
 * link, the cymbal must stay playable where the panel leaves it, and the panel itself must not play.
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
    width: 1280,
    height: 720,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  await browser.addInitScript(() => {
    window.__strikes = 0;
    window.__prints = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.matchTo && window.__slowComparison) {
        window.__slowComparison = false;
        setTimeout(() => send.call(this, message, ...args), 750);
        return;
      }
      return send.call(this, message, ...args);
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.__strikes++;
      window.__peak = this.buffer.getChannelData(0).reduce((p, x) => Math.max(p, Math.abs(x)), 0);
      window.__prints.push(
        this.buffer.getChannelData(0).reduce((a, x, i) => a + (1 + (i % 37)) * Math.abs(x), 0)
      );
      return start.apply(this, args);
    };
  });
  await browser.open(`${serverUrl(server)}?dpr=1`);
  await browser.waitReady();

  const state = () =>
    browser.evaluate(() => {
      const panel = document.querySelector('.panel');
      const field = (label) =>
        [...panel.querySelectorAll('.panel__field')].find(
          (f) => f.querySelector('label').textContent === label
        );
      return {
        search: location.search,
        summary: panel.querySelector('.panel__summary').textContent,
        diameterMax: field('Diameter').querySelector('input').max,
        bellSizeDisabled: field('Bell size').querySelector('input').disabled,
        hammerAgainDisabled: [...panel.querySelectorAll('button')].find(
          (b) => b.textContent === 'Hammer it again'
        ).disabled,
        rawBellDisabled: [...panel.querySelectorAll('label')]
          .find((l) => l.textContent === 'Leave the bell raw')
          .querySelector('input').disabled,
        open: panel.dataset.open,
        bodyHidden: panel.querySelector('.panel__body').hidden,
        unlabelled: [...panel.querySelectorAll('select, input')].filter((c) => !c.labels?.length).length,
      };
    });
  const set = (label, value) =>
    browser.evaluate(
      (label, value) => {
        const panel = document.querySelector('.panel');
        const radio = [...panel.querySelectorAll('input[type=radio]')].find(
          (r) => r.parentElement.textContent === value
        );
        if (radio) return radio.click();
        const control = [...panel.querySelectorAll('.panel__field')]
          .find((f) => f.querySelector('label').textContent === label)
          .querySelector('select, input');
        control.value = value;
        control.dispatchEvent(
          new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })
        );
      },
      label,
      value
    );
  const click = (x, y) =>
    browser.evaluate(
      async (x, y) => {
        const before = window.__strikes;
        const target = document.elementFromPoint(x, y);
        const init = { clientX: x, clientY: y, bubbles: true, pointerId: 1, isPrimary: true };
        for (const type of ['pointermove', 'pointerdown', 'pointerup'])
          target.dispatchEvent(new PointerEvent(type, init));
        await new Promise((r) => setTimeout(r, 900));
        return { strikes: window.__strikes - before, onCanvas: target.tagName === 'CANVAS' };
      },
      x,
      y
    );

  const initial = await state();
  assert.deepEqual(
    await browser.evaluate(() =>
      Array.from(document.querySelectorAll('.panel__choice input'), (c) => c.value)
    ),
    ['splash', 'crash', 'ride', 'china']
  );
  assert.equal(
    await browser.evaluate(() => document.querySelector('option[value="predictive"]').selected),
    true
  );
  assert.equal(initial.open, 'true', 'The panel should start open on a wide screen');
  assert.equal(initial.unlabelled, 0, 'Every control needs a label');
  const compare = (label) =>
    browser.evaluate((label) => {
      const section = document.querySelector('.panel__compare');
      section.open = true;
      const button = [...section.querySelectorAll('button')].find((b) => b.textContent === label);
      if (!button || button.disabled) throw new Error(`Missing or disabled ${label}`);
      button.click();
    }, label);
  const listen = async (label, ms = 550) => {
    const count = await browser.evaluate(() => window.__prints.length);
    await compare(label);
    return browser.evaluate(
      async (count, ms) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return window.__prints.slice(count);
      },
      count,
      ms
    );
  };
  assert.match(initial.summary, /18″ Crash/);

  // The panel sits on the right: the cymbal is centred in what is left, and still playable there
  const panelLeft = await browser.evaluate(
    () => document.querySelector('.panel').getBoundingClientRect().left
  );
  const onCymbal = await click(panelLeft / 2 + 120, 430);
  assert.deepEqual(
    onCymbal,
    { strikes: 1, onCanvas: true },
    'Cymbal not under the pointer where the panel leaves it'
  );
  const onPanel = await click(panelLeft + 40, 40);
  assert.deepEqual(onPanel, { strikes: 0, onCanvas: false }, 'A click on the panel played the cymbal');
  const loud = await browser.evaluate(() => window.__peak);
  assert.equal(initial.rawBellDisabled, false);
  await set('Top coverage', 'edge');
  assert.equal((await state()).rawBellDisabled, true);
  await set('Top coverage', 'full');
  await set('Pattern', 'none');
  assert.equal((await state()).hammerAgainDisabled, true);
  await set('Pattern', 'hand');
  await set('Strike strength', '25');
  assert.ok((await state()).search.includes('strength=25'));
  assert.equal((await click(panelLeft / 2 + 120, 430)).strikes, 1);
  assert.ok(
    (await browser.evaluate(() => window.__peak)) < loud * 0.5,
    'Strike strength did not change playback'
  );
  await set('Strike strength', '90');
  assert.ok(!(await state()).search.includes('strength='));
  await compare('Save A');
  await set('Finish', 'brilliant');
  const [a] = await listen('Play A');
  const [b] = await listen('Play B');
  assert.ok(a > 0 && b > 0 && a !== b, 'Saved and current sounds must differ');
  assert.deepEqual(await listen('Loop A/B', 3650), [a, b]);
  await compare('Stop');
  await set('Impact radius', 'bow');
  assert.notEqual((await listen('Play A'))[0], a);
  await set('Impact radius', 'edge');
  await compare('Replace A');
  assert.deepEqual(await listen('Play A'), await listen('Play B'));
  await set('Sound engine', 'neural');
  assert.ok((await state()).search.includes('sound=neural'));
  const [savedPrediction] = await listen('Play A');
  const [neural] = await listen('Play B');
  assert.ok(
    savedPrediction > 0 && neural > 0 && savedPrediction !== neural,
    'Engine selection must be saved with A'
  );
  assert.deepEqual(await listen('Play A'), [savedPrediction]);
  await set('Sound engine', 'hybrid');
  assert.ok((await state()).search.includes('sound=hybrid'));
  await set('Sound engine', 'predictive');
  assert.ok(!(await state()).search.includes('sound='));
  assert.deepEqual(await listen('Play A'), await listen('Play B'));
  await compare('Loop A/B');
  await set('Finish', 'traditional');
  assert.equal(
    await browser.evaluate(() =>
      document.querySelector('.panel__compare [aria-pressed]').getAttribute('aria-pressed')
    ),
    'false'
  );

  await set('Type', 'China');
  await set('Weight', 'heavy');
  await set('Diameter', '20');
  await set('Bell', 'none');
  await set('Finish', 'brilliant');
  const changed = await state();
  for (const part of ['type=china', 'weight=heavy', 'size=20', 'bell=none', 'finish=brilliant']) {
    assert.ok(changed.search.includes(part), `${part} missing from ${changed.search}`);
  }
  assert.match(changed.summary, /20″ China/);
  assert.equal(changed.diameterMax, '22', 'Diameter range did not follow the type');
  assert.equal(changed.bellSizeDisabled, true, 'Bell sliders should be off on a cymbal with no bell');
  assert.equal(changed.rawBellDisabled, true);

  await browser.evaluate(() => document.querySelector('.panel__toggle').click());
  const closed = await state();
  assert.equal(closed.bodyHidden, true);

  await browser.evaluate(() => {
    document.querySelector('.panel__toggle').click();
    [...document.querySelectorAll('.panel__button')].find((b) => b.textContent === 'Reset').click();
    [...document.querySelectorAll('.panel__button')].find((b) => b.textContent === 'Under').click();
  });
  await browser.waitReady(3);
  const reset = await state();
  assert.ok(
    !reset.search.includes('finish=') && reset.search.includes('type=china'),
    `Reset left ${reset.search}`
  );

  await browser.open(`${serverUrl(server)}?sound=matched&strength=25&dpr=1`);
  await browser.waitReady();
  await set('Reference preset', 'innovations');
  assert.ok(
    await browser.evaluate(() =>
      document.querySelector('.panel__field a').href.includes('model=innovations')
    )
  );
  await compare('Save A');
  await set('Sound engine', 'neural');
  const [matched] = await listen('Play A');
  const [dry] = await listen('Play B');
  assert.ok(matched > 0 && dry > 0 && matched !== dry);
  assert.deepEqual(await listen('Play A'), [matched]);
  assert.ok((await browser.evaluate(() => window.__peak)) < 0.35);
  await set('Sound engine', 'matched');
  await set('Reference preset', '572221');
  assert.match((await state()).summary, /22″ Crash/);
  await set('Reference preset', '142867');
  assert.match((await state()).summary, /20″ Ride/);
  const search = (await state()).search;
  assert.ok(search.includes('sound=matched') && search.includes('strength=25'));
  await browser.open(`${serverUrl(server)}${search}`);
  await browser.waitReady();
  assert.equal(
    await browser.evaluate(() => document.querySelector('option[value="142867"]').selected),
    true
  );
  await set('Impact radius', 'bell');
  await compare('Save A');
  await set('Sound engine', 'neural');
  await browser.evaluate(() => {
    window.__slowComparison = true;
  });
  const [bell] = await listen('Play A', 1400);
  const [plain] = await listen('Play B');
  assert.ok(bell > 0 && plain > 0 && bell !== plain);
  await set('Sound engine', 'predictive');
  await set('Build preset', '158833');
  const build = await state();
  assert.match(build.summary, /18″ Crash · 1349 g/);
  assert.ok(!build.search.includes('sound='));
  await browser.open(`${serverUrl(server)}${build.search}`);
  await browser.waitReady();
  assert.equal(
    await browser.evaluate(() => document.querySelector('option[value="158833"]').selected),
    true
  );
  await compare('Save A');
  await set('Sound engine', 'neural');
  const [predicted] = await listen('Play A');
  const [unfiltered] = await listen('Play B');
  assert.ok(predicted > 0 && unfiltered > 0 && predicted !== unfiltered);
  await set('Sound engine', 'predictive');
  await set('Mass', '1401');
  assert.match((await state()).search, /grams=1401/);
  await set('Weight', 'light');
  assert.ok(!(await state()).search.includes('grams='));
  await set('Sound engine', 'matched');
  await set('Reference preset', '142867');
  assert.match((await state()).summary, /20″ Ride/);
  assert.deepEqual(browser.errors, [], `Console errors:\n${browser.errors.join('\n')}`);
  console.log('[check:ui] all passed.');
} catch (error) {
  console.error(`[check:ui] FAIL: ${error.stack ?? error}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
}
