import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from 'vite';

let vite;
let catalog;
let specs;
let profile;
let url;
let ConfiguratorStore;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  catalog = await vite.ssrLoadModule('/src/configurator/catalog.ts');
  specs = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  profile = await vite.ssrLoadModule('/src/configurator/profile.ts');
  url = await vite.ssrLoadModule('/src/configurator/urlState.ts');
  ({ ConfiguratorStore } = await vite.ssrLoadModule('/src/configurator/ConfiguratorStore.ts'));
});

after(() => vite?.close());

/** Every type at its smallest, default and largest diameter, in every weight class. */
function* allSpecs() {
  for (const type of catalog.CYMBAL_TYPE_IDS) {
    const info = catalog.CYMBAL_TYPES[type];
    for (const diameter of [info.minDiameter, info.defaults.diameter, info.maxDiameter]) {
      for (const weight of catalog.WEIGHT_CLASS_IDS) {
        yield { ...specs.createSpec(type), diameter, weight };
      }
    }
  }
}

describe('deriveShape', () => {
  it('gives a 20" medium ride the mass and thickness of a real one', () => {
    const shape = profile.deriveShape({ ...specs.createSpec('ride'), diameter: 20, weight: 'medium' });
    assert.equal(Math.round(shape.radius * 1000), 254);
    assert.ok(shape.mass > 2.066 && shape.mass < 2.314, `mass ${shape.mass}`);
    // Calipered rides: centre up to 1.5 mm, edge 0.8–1.4 mm
    assert.ok(
      shape.centerThickness > 0.0012 && shape.centerThickness < 0.0019,
      `${shape.centerThickness}`
    );
    assert.ok(shape.edgeThickness > 0.0007 && shape.edgeThickness < 0.0014, `${shape.edgeThickness}`);
  });

  it('keeps every catalogue cymbal within plausible sheet thickness', () => {
    for (const spec of allSpecs()) {
      const shape = profile.deriveShape(spec);
      const label = `${spec.type} ${spec.diameter}" ${spec.weight}`;
      assert.ok(shape.edgeThickness > 0.0003, `${label}: edge ${shape.edgeThickness}`);
      assert.ok(shape.centerThickness < 0.0035, `${label}: centre ${shape.centerThickness}`);
      assert.ok(shape.edgeThickness <= shape.centerThickness + 1e-9, label);
    }
  });

  it('recovers the target mass when the solid is integrated back', () => {
    for (const spec of allSpecs()) {
      const shape = profile.deriveShape(spec);
      const steps = 4000;
      const dr = (shape.radius - shape.holeRadius) / steps;
      let volume = 0;
      for (let i = 0; i < steps; i++) {
        const r = shape.holeRadius + (i + 0.5) * dr;
        const dz = shape.height(r + dr / 2) - shape.height(r - dr / 2);
        volume += 2 * Math.PI * r * shape.thickness(r) * Math.hypot(dr, dz);
      }
      const mass = volume * catalog.BRONZE_DENSITY;
      assert.ok(
        Math.abs(mass - shape.mass) / shape.mass < 0.01,
        `${spec.type} ${spec.diameter}": ${mass}`
      );
    }
  });

  it('has a continuous surface, a raised bell, and a flange only on chinas', () => {
    for (const spec of allSpecs()) {
      const shape = profile.deriveShape(spec);
      const steps = 2000;
      const dr = (shape.radius - shape.holeRadius) / steps;
      let prev = shape.height(shape.holeRadius);
      for (let i = 1; i <= steps; i++) {
        const h = shape.height(shape.holeRadius + i * dr);
        // The steepest wall, a square china bell, stays far below a 0.5 mm jump per step
        assert.ok(Math.abs(h - prev) < 0.0005, `${spec.type} ${spec.diameter}": jump at step ${i}`);
        prev = h;
      }
      assert.ok(shape.height(shape.holeRadius) > shape.height(shape.bellRadius));
      const lifted = shape.height(shape.radius) > shape.height(shape.flangeStart);
      assert.equal(lifted, spec.type === 'china');
    }
  });

  it('makes a flat ride without a bell', () => {
    const shape = profile.deriveShape({ ...specs.createSpec('ride'), bellShape: 'none' });
    assert.equal(shape.bellRadius, 0);
    assert.equal(shape.bellHeight, 0);
  });
});

describe('buildMeridian', () => {
  it('returns a closed outline with unit normals pointing away from the metal', () => {
    for (const type of catalog.CYMBAL_TYPE_IDS) {
      const shape = profile.deriveShape(specs.createSpec(type));
      const m = profile.buildMeridian(shape, 64);
      assert.equal(m.positions.length, m.count * 2);
      let area = 0;
      for (let i = 0; i < m.count; i++) {
        const j = (i + 1) % m.count;
        const [r0, y0, r1, y1] = [
          m.positions[i * 2],
          m.positions[i * 2 + 1],
          m.positions[j * 2],
          m.positions[j * 2 + 1],
        ];
        area += r0 * y1 - r1 * y0;
        assert.ok(Math.abs(Math.hypot(m.normals[i * 2], m.normals[i * 2 + 1]) - 1) < 1e-4);
        assert.ok(r0 >= shape.holeRadius - 1e-6, `${type}: point ${i} inside the hole`);
      }
      // Top outwards then bottom inwards runs clockwise in (r, y): negative signed area
      assert.ok(area < 0, `${type}: outline winding`);
      // First sample is the top face at the hole, facing up
      assert.ok(m.normals[1] > 0.5);
    }
  });
});

describe('normalizeSpec', () => {
  it('clamps the diameter to the type and falls back on unknown values', () => {
    const spec = specs.normalizeSpec({
      type: 'splash',
      diameter: 30,
      weight: 'nope',
      profile: 7,
      taper: Number.NaN,
    });
    assert.equal(spec.diameter, 12);
    assert.equal(spec.weight, catalog.CYMBAL_TYPES.splash.defaults.weight);
    assert.equal(spec.profile, 1);
    assert.equal(spec.taper, catalog.CYMBAL_TYPES.splash.defaults.taper);
    assert.equal(specs.normalizeSpec({ type: 'gong' }).type, 'crash');
  });
});

describe('urlState', () => {
  it('round-trips every catalogue cymbal', () => {
    for (const spec of allSpecs()) {
      assert.deepEqual(url.specFromQuery(url.specToQuery(spec)), spec);
    }
    const custom = {
      ...specs.createSpec('china'),
      bellShape: 'flat',
      bellSize: 0.13,
      profile: 0.87,
      taper: 1,
    };
    assert.deepEqual(url.specFromQuery(url.specToQuery(custom)), custom);
  });

  it('writes nothing for the default cymbal and keeps unrelated flags', () => {
    assert.equal(url.specToQuery(specs.createSpec()), '');
    assert.equal(url.specToQuery(specs.createSpec(), '?debug&stats'), '?debug&stats');
    const query = url.specToQuery({ ...specs.createSpec('ride'), diameter: 22 }, '?debug');
    assert.equal(query, '?debug&type=ride&size=22');
  });

  it('survives a hostile query string', () => {
    const spec = url.specFromQuery('?type=<script>&size=abc&bs=-4&weight=');
    // Out-of-range numbers clamp, everything unreadable falls back to the default
    assert.deepEqual(spec, { ...specs.createSpec('crash'), bellSize: 0 });
  });
});

describe('ConfiguratorStore', () => {
  it('notifies on real changes only and resets shape fields on a type change', () => {
    const store = new ConfiguratorStore();
    const seen = [];
    store.onChange.add((spec) => seen.push(spec));
    store.update({ profile: store.spec.profile });
    assert.equal(seen.length, 0);
    store.update({ profile: 0.9 });
    store.update({ type: 'china' });
    assert.equal(seen.length, 2);
    assert.deepEqual(store.spec, specs.createSpec('china'));
  });
});
