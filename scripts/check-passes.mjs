#!/usr/bin/env node
/**
 * Measures the optional post passes on synthetic scenes with a known answer (`lib/pass-rig.js`), on WebGPU and
 * WebGL2. `smoke:post` only proves that every pass runs; this proves what it does to the image.
 */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { launchBrowser, serverUrl } from './lib/browser.mjs';

/** Each check runs in the page and returns `{ name: [value, min, max] }`. */
const CHECKS = {
  /** An empty floor has no occlusion; a box darkens it only where they touch. */
  gtao: async (forceWebGL) => {
    const { createRig, THREE, TSL } = await import('/scripts/lib/pass-rig.js');
    const measure = async (withBox) => {
      const rig = await createRig({
        forceWebGL,
        gtao: true,
        debugView: 'gtao',
        profile: { gtaoIntensity: 1, gtaoRadius: 0.6 },
      });
      rig.camera.position.set(0, 2, 5);
      rig.camera.lookAt(0, 0, 0);
      rig.add(new THREE.PlaneGeometry(200, 200), TSL.vec3(0.5)).rotation.x = -Math.PI / 2;
      if (withBox) rig.add(new THREE.BoxGeometry(1, 1, 1), TSL.vec3(0.5)).position.y = 0.5;
      const pixels = await rig.render(4);
      const result = {
        darkest: rig.darkest(pixels),
        contact: rig.average(pixels, 0, 0, 0.6),
        open: rig.average(pixels, -2, 0, 1),
      };
      rig.dispose();
      return result;
    };
    const empty = await measure(false);
    const box = await measure(true);
    return {
      'empty floor, darkest AO': [empty.darkest, 252, 255],
      'open floor next to a box': [box.open, 252, 255],
      'contact with the box': [box.contact, 150, 235],
    };
  },

  /** Occlusion may only darken, also on HDR surfaces, and must survive the bokeh. */
  gtaoComposite: async (forceWebGL) => {
    const { createRig, THREE, TSL } = await import('/scripts/lib/pass-rig.js');
    const shot = async (brightness, options, profile) => {
      const rig = await createRig({ forceWebGL, ...options, profile: { exposure: 0.2, ...profile } });
      rig.camera.position.set(0, 2, 5);
      rig.camera.lookAt(0, 0, 0);
      rig.add(new THREE.PlaneGeometry(200, 200), TSL.vec3(brightness)).rotation.x = -Math.PI / 2;
      rig.add(new THREE.BoxGeometry(1, 1, 1), TSL.vec3(brightness)).position.y = 0.5;
      const pixels = await rig.render(4);
      const contact = rig.average(pixels, 0, 0, 0.6);
      rig.dispose();
      return { contact };
    };
    const ao = { gtaoIntensity: 1, gtaoRadius: 0.6 };
    const lens = { bokehAperture: 0.3, bokehFocusDistance: 5 };
    const [plain, occluded] = [await shot(4, {}, {}), await shot(4, { gtao: true }, ao)];
    const [blurred, both] = [
      await shot(0.2, { bokeh: true }, lens),
      await shot(0.2, { bokeh: true, gtao: true }, { ...lens, ...ao }),
    ];
    return {
      'HDR contact, change': [occluded.contact - plain.contact, -80, 0],
      'GTAO with bokeh, contact change': [both.contact - blurred.contact, -80, -3],
    };
  },

  /** Focused pixels keep their full resolution; the background is really blurred. */
  bokeh: async (forceWebGL) => {
    const { createRig, THREE, TSL, rms } = await import('/scripts/lib/pass-rig.js');
    const shot = async (z, options, profile) => {
      const rig = await createRig({ forceWebGL, ...options, profile });
      const cell = TSL.uv().mul(600).floor();
      const checker = TSL.vec3(cell.x.add(cell.y).mod(2).mul(0.6).add(0.1));
      rig.add(new THREE.PlaneGeometry(40, 40), checker).position.z = z;
      const pixels = await rig.render(4);
      rig.dispose();
      return pixels;
    };
    const lens = { bokehAperture: 0.65, bokehFocusDistance: 5 };
    return {
      'in focus, error': [rms(await shot(0, {}, {}), await shot(0, { bokeh: true }, lens)), 0, 0.5],
      'background, change': [rms(await shot(-6, {}, {}), await shot(-6, { bokeh: true }, lens)), 5, 100],
    };
  },

  /** Strength 0 leaves nothing behind, and a small highlight keeps its energy while it moves. */
  bloom: async (forceWebGL) => {
    const { createRig, THREE, TSL, rms } = await import('/scripts/lib/pass-rig.js');
    const results = {};
    for (const bloomMode of forceWebGL ? ['pyramid'] : ['pyramid', 'fft']) {
      const rig = await createRig({ forceWebGL, bloomMode });
      rig.add(new THREE.PlaneGeometry(1, 1), TSL.vec3(6));
      const before = await rig.render(4);
      rig.profile.bloomStrength = 1;
      const on = await rig.render(4);
      rig.profile.bloomStrength = 0;
      results[`${bloomMode} on, change`] = [rms(before, on), 20, 255];
      results[`${bloomMode} back to 0, residue`] = [rms(before, await rig.render(4)), 0, 0.5];
      rig.dispose();

      const small = await createRig({
        forceWebGL,
        width: 1920,
        height: 1080,
        bloomMode,
        debugView: 'bloom',
        profile: { bloomStrength: 6 },
      });
      const pixel = (2 * 5 * Math.tan(Math.PI / 8)) / 1080;
      const light = small.add(new THREE.PlaneGeometry(4 * pixel, 4 * pixel), TSL.vec3(12));
      const energy = [];
      for (let i = 0; i < 24; i++) {
        light.position.set((i * 0.37 + 0.1) * pixel, i * 0.23 * pixel, 0);
        energy.push(small.total(await small.render(1)));
      }
      const mean = energy.reduce((a, b) => a + b) / energy.length;
      results[`${bloomMode} moving light, min`] = [Math.min(...energy) / mean, 0.75, 1];
      results[`${bloomMode} moving light, max`] = [Math.max(...energy) / mean, 1, 1.25];
      small.dispose();
    }
    return results;
  },

  /** The flare does not follow the bloom strength. */
  flare: async (forceWebGL) => {
    const { createRig, THREE, TSL } = await import('/scripts/lib/pass-rig.js');
    const results = {};
    for (const bloomMode of forceWebGL ? ['pyramid'] : ['pyramid', 'fft']) {
      const light = [];
      for (const bloomStrength of [0, 1]) {
        const rig = await createRig({
          forceWebGL,
          bloomMode,
          lensFlare: true,
          debugView: 'flare',
          profile: { bloomStrength, lensFlareIntensity: 1 },
        });
        rig.add(new THREE.PlaneGeometry(0.5, 0.5), TSL.vec3(12)).position.set(-1.5, 1, 0);
        light.push(rig.total(await rig.render(4)));
        rig.dispose();
      }
      results[`${bloomMode} strength 0 / strength 1`] = [light[0] / light[1], 0.98, 1.02];
    }
    return results;
  },

  /** Error of a moving, detailed subject against the same pose supersampled 4x4. */
  antialiasing: async (forceWebGL) => {
    const { createRig, THREE, TSL, rms } = await import('/scripts/lib/pass-rig.js');
    const [width, height, scale] = [480, 270, 4];
    const pixel = (2 * 5 * Math.tan(Math.PI / 8)) / height;
    const build = (rig) => {
      const pattern = (x, y, amount, base) =>
        TSL.vec3(
          TSL.sin(TSL.uv().x.mul(x))
            .mul(TSL.sin(TSL.uv().y.mul(y)))
            .mul(amount)
            .add(base)
        );
      rig.add(new THREE.PlaneGeometry(40, 40), pattern(900, 700, 0.15, 0.2)).position.z = -6;
      const card = rig.add(new THREE.PlaneGeometry(2.4, 2.4), pattern(150, 130, 0.35, 0.45));
      const bar = rig.add(new THREE.PlaneGeometry(0.03, 3.5), TSL.vec3(1.5));
      bar.rotation.z = 0.3;
      bar.position.z = 0.1;
      const subject = new THREE.Group();
      subject.add(card, bar);
      rig.scene.add(subject);
      return subject;
    };
    const reference = await createRig({ forceWebGL, width: width * scale, height: height * scale });
    const target = build(reference);
    const results = {};
    for (const [aaMode, speed, limit] of [
      ['smaa', 1.37, 1.3],
      ['taa', 0, 1.3],
      ['taa', 0.3, 2],
      ['taa', 1.37, 2.2],
    ]) {
      const rig = await createRig({ forceWebGL, width, height, aaMode });
      const subject = build(rig);
      const pixels = await rig.render(41, (i) => {
        subject.position.x = (i * speed + 0.13) * pixel - 0.8;
      });
      target.position.copy(subject.position);
      const expected = reference.downsample(await reference.render(2), scale);
      results[`${aaMode} at ${speed} px/frame, error`] = [rms(pixels, expected), 0, limit];
      rig.dispose();
    }
    reference.dispose();
    return results;
  },
};

const only = process.argv[2]?.split(',') ?? Object.keys(CHECKS);
const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  logLevel: 'silent',
});
let browser;
let failed = 0;
try {
  await server.listen();
  browser = await launchBrowser({ width: 1920, height: 1080 });
  for (const forceWebGL of [false, true]) {
    for (const name of only) {
      await browser.open(`${serverUrl(server)}robots.txt`);
      let results = {};
      try {
        results = await browser.evaluate(CHECKS[name], forceWebGL);
        const api = await browser.graphicsApi();
        if (api !== 'none') throw new Error(`A rig left its ${api} canvas behind`);
      } catch (err) {
        browser.errors.push(err.message);
      }
      for (const [label, [value, min, max]] of Object.entries(results)) {
        const ok = value >= min && value <= max;
        if (!ok) failed++;
        console.log(
          `  ${ok ? 'PASS' : 'FAIL'}  ${forceWebGL ? 'webgl2' : 'webgpu'}  ${name}: ${label} ` +
            `${value.toFixed(2)} (${min} to ${max})`
        );
      }
      for (const error of browser.errors) {
        failed++;
        console.error(`  FAIL  ${forceWebGL ? 'webgl2' : 'webgpu'}  ${name}: ${error}`);
      }
    }
  }
} catch (err) {
  failed++;
  console.error('[check:passes] ERROR:', err);
} finally {
  await browser?.close();
  await server.close();
}
console.log(`[check:passes] ${failed === 0 ? 'all passed' : `${failed} failed`}.`);
process.exit(failed > 0 ? 1 : 0);
