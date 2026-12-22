#!/usr/bin/env node
/**
 * Drives the ?debug panel of the cymbal scene in headless Chrome:
 * - an optional pass switched off stops running and keeps its values, and a profile can still raise `auto` passes
 * - a look preset saved, reset and loaded again, also after a reload, gives the same file and the same frame
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
let browser;
let failed = false;
try {
  await server.listen();
  browser = await launchBrowser({ width: 640, height: 360 });
  await browser.addInitScript(instrumentPage);
  const open = async (query) => {
    await browser.open(`${serverUrl(server)}?debug&dpr=1&fixTime=2.5&${query}`);
    await browser.waitReady(20);
  };
  const page = (name, ...args) =>
    browser.evaluate((fn, params) => window.lookCheck[fn](...params), name, args);

  // Off wins over the profile and keeps the value.
  await open('bokeh=1');
  assert.equal(await page('countPasses', 'Post.DoF'), 2);
  await page('select', 'Bokeh', 'Pass', 'Off');
  assert.equal(await page('countPasses', 'Post.DoF'), 0, 'Bokeh still runs when switched off');
  const off = JSON.parse(await page('save'));
  assert.equal(off.post.bokeh, 'off');
  assert.equal(off.profile.bokehAperture, 0.65, 'Switching the pass off changed its aperture');
  await page('select', 'Bokeh', 'Pass', 'On');
  assert.equal(await page('countPasses', 'Post.DoF'), 2);

  // Auto follows the profile. GTAO costs nothing until its intensity rises.
  await open('');
  const initial = { file: await page('save'), frame: await page('frame') };
  assert.equal(await page('countPasses', 'Post.GTAO'), 0);
  await page('type', 'GTAO', 'Intensity', 1);
  assert.equal(await page('countPasses', 'Post.GTAO'), 2, 'Auto did not start GTAO');

  // Round trip through a file.
  await page('select', 'Bokeh', 'Pass', 'On');
  await page('select', 'Bokeh', 'Pass', 'Off');
  await page('select', 'Grade', 'ToneMap', 'ACES');
  await page('type', 'Grade', 'Saturation', 1.15);
  await page('type', 'Mastering', 'Vignette', 0.8);
  await page('type', 'Studio Look', 'Studio Gain', 2);
  const edited = { file: await page('save'), frame: await page('frame') };
  assert.equal(JSON.parse(edited.file).profile.saturation, 1.15, 'The file has slider rounding noise');
  assert.notEqual(edited.frame, initial.frame);

  await page('click', 'Reset');
  assert.equal(await page('save'), initial.file, 'Reset did not restore the values');
  assert.equal(await page('frame'), initial.frame, 'Reset did not restore the frame');
  assert.equal(await page('countPasses', 'Post.GTAO'), 0, 'Reset left GTAO running');

  await page('load', edited.file);
  assert.equal(await page('save'), edited.file, 'Loading changed the values');
  assert.equal(await page('frame'), edited.frame, 'Loading did not restore the frame');

  await open('');
  await page('load', edited.file);
  assert.equal(await page('save'), edited.file, 'Loading after a reload changed the values');
  assert.equal(await page('frame'), edited.frame, 'Loading after a reload did not restore the frame');
  assert.deepEqual(browser.errors, []);

  // Values between two slider steps are kept as written.
  const precise = JSON.parse(edited.file);
  precise.profile.exposure = 1.2345;
  precise.profile.saturation = 1.15;
  await page('load', JSON.stringify(precise));
  assert.deepEqual(JSON.parse(await page('save')), precise, 'Loading rounded the values');

  // An invalid file is reported and changes nothing.
  await page('load', '{ "version": 99 }');
  assert.deepEqual(JSON.parse(await page('save')), precise, 'An invalid file changed the look');
  assert.match(browser.errors.join(), /Unsupported look preset version: 99/);
  console.log('[check:look] all passed.');
} catch (err) {
  failed = true;
  console.error('[check:look] FAIL:', err.message, browser?.errors ?? '');
} finally {
  await browser?.close();
  await server.close();
}
process.exit(failed ? 1 : 0);

/** Runs before the app. */
function instrumentPage() {
  const labels = new WeakMap();
  let passes = [];
  const { createView } = GPUTexture.prototype;
  GPUTexture.prototype.createView = function (...args) {
    const view = createView.apply(this, args);
    labels.set(view, this.label);
    return view;
  };
  const { beginRenderPass } = GPUCommandEncoder.prototype;
  GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
    passes.push(labels.get(descriptor.colorAttachments[0]?.view) ?? '');
    return beginRenderPass.call(this, descriptor);
  };

  // Files saved and picked by the panel.
  let saved = null;
  let picked = null;
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    saved = blob;
    return createObjectURL(blob);
  };
  HTMLAnchorElement.prototype.click = () => {};
  HTMLInputElement.prototype.click = function () {
    const transfer = new DataTransfer();
    transfer.items.add(new File([picked], 'look.json'));
    this.files = transfer.files;
    this.dispatchEvent(new Event('change'));
  };

  const frames = async (count) => {
    for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
  };
  const button = (title) =>
    [...document.querySelectorAll('.tp-btnv_b')].find((el) => el.textContent.startsWith(title));
  const control = (folderTitle, label, selector) => {
    const folder = [...document.querySelectorAll('.tp-fldv')].findLast((el) =>
      el.querySelector('.tp-fldv_t').textContent.includes(folderTitle)
    );
    const row = [...folder.querySelectorAll('.tp-lblv')].find(
      (el) => el.querySelector('.tp-lblv_l').textContent === label
    );
    return row.querySelector(selector);
  };
  window.lookCheck = {
    async countPasses(prefix) {
      await frames(4);
      passes = [];
      await frames(1);
      return passes.filter((name) => name.startsWith(prefix)).length;
    },
    select(folder, label, option) {
      const select = control(folder, label, 'select');
      select.selectedIndex = [...select.options].findIndex((o) => o.textContent === option);
      select.dispatchEvent(new Event('change'));
    },
    type(folder, label, value) {
      const input = control(folder, label, 'input');
      input.value = value;
      input.dispatchEvent(new Event('change'));
    },
    click: (title) => button(title).click(),
    save() {
      button('Save').click();
      return saved.text();
    },
    async load(text) {
      picked = text;
      button('Load').click();
      await frames(4);
    },
    async frame() {
      await frames(4);
      const canvas = document.querySelector('canvas');
      const context = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
      context.drawImage(canvas, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const hash = await crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    },
  };
}
