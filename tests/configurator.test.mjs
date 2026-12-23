import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Vector3 } from 'three/webgpu';
import { createServer } from 'vite';

let vite;
let catalog;
let specs;
let profile;
let url;
let ConfiguratorStore;
let hammering;
let surface;
let motion;
let geometry;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  catalog = await vite.ssrLoadModule('/src/configurator/catalog.ts');
  specs = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  profile = await vite.ssrLoadModule('/src/configurator/profile.ts');
  url = await vite.ssrLoadModule('/src/configurator/urlState.ts');
  hammering = await vite.ssrLoadModule('/src/configurator/hammering.ts');
  surface = await vite.ssrLoadModule('/src/configurator/surface.ts');
  motion = await vite.ssrLoadModule('/src/scenes/cymbal/strikeMotion.ts');
  geometry = await vite.ssrLoadModule('/src/scenes/cymbal/geometry.ts');
  ({ ConfiguratorStore } = await vite.ssrLoadModule('/src/configurator/ConfiguratorStore.ts'));
});

after(() => vite?.close());

describe('strike motion', () => {
  const shape = (diameter, weight) => profile.deriveShape(specs.normalizeSpec({ diameter, weight }));
  const strike = (plate, radius = 1, force = 1, underside = false, angle = 0) => {
    const state = new motion.StrikeMotion();
    state.hit(plate, plate.radius * radius, angle, force, underside);
    return state;
  };
  const peak = (state) => {
    let dip = 0;
    for (let i = 0; i < 30; i++) {
      state.advance(1 / 240);
      dip = Math.max(dip, -state.bend[0] - state.bend[2]);
    }
    return dip;
  };

  it('flexes more with free span, thinner metal, strike strength and distance from the bell', () => {
    const thin = shape(22, 'extraLight');
    const rim = peak(strike(thin));
    assert.ok(rim > 0.01);
    assert.ok(rim > 2 * peak(strike(shape(22, 'heavy'))));
    assert.ok(rim > 2 * peak(strike(shape(14, 'extraLight'))));
    assert.ok(rim > 3 * peak(strike(thin, 0.55)));
    assert.equal(peak(strike(thin, 0.1)), 0);
    assert.equal(peak(strike(thin, 1, 0.5)), rim / 2);
  });

  it('keeps the hole centred on the stand through rebounds and bell changes', async () => {
    const { CymbalScene } = await vite.ssrLoadModule('/src/scenes/CymbalScene.ts');
    const store = new ConfiguratorStore({ type: 'ride', diameter: 22 });
    const engine = { capabilities: { isMobile: true }, motion: { prefersReducedMotion: false } };
    const scene = new CymbalScene(engine, { resetTemporalHistory() {} }, store);
    scene.mesh = new geometry.CymbalMesh(scene.buildGeometry(), null, scene.motion.bend);
    scene.root.add(scene.mesh);
    store.onChange.add((next, prev) => scene.handleChange(next, prev));
    for (const patch of [{}, { bellHeight: 1, profile: 1 }, { bellShape: 'none' }]) {
      store.update(patch);
      const plate = profile.deriveShape(store.spec);
      const centre = new Vector3(0, plate.height(plate.holeRadius), 0);
      scene.motion.hit(plate, plate.radius, 0, 1, false);
      for (let frame = 0; frame < 90; frame++) {
        if (frame === 12) scene.motion.hit(plate, plate.radius, Math.PI / 2, 1, true);
        scene.updateMotion(1 / 60);
        const world = scene.mesh.localToWorld(centre.clone());
        assert.ok(world.distanceTo(centre) < 1e-9, `Hole shifted by ${world.distanceTo(centre)} m`);
        if (frame === 8) assert.ok(scene.mesh.localToWorld(new Vector3(plate.radius, 0, 0)).y < -0.01);
      }
    }
    scene.mesh.geometry.dispose();
    store.dispose();
  });

  it('tracks the bent surface for picking, including the underside and the fixed bell', () => {
    const plate = shape(22, 'extraLight');
    const state = strike(plate, 1, 1, false, Math.PI / 2);
    const reverse = strike(plate, 1, 1, true, Math.PI / 2);
    state.advance(0.05);
    reverse.advance(0.05);
    const g = geometry.createCymbalGeometry(plate, { radialSamples: 32, angularSegments: 16 });
    const mesh = new geometry.CymbalMesh(g, null, state.bend);
    const point = new Vector3();
    const rows = g.attributes.position.count / 17;
    const offset = (column, row) => {
      const i = column * rows + row;
      return mesh.getVertexPosition(i, point).y - g.attributes.position.getY(i);
    };
    assert.ok(offset(4, 32) < -0.01);
    assert.ok(offset(0, 32) > 0);
    assert.equal(offset(4, 1), 0);
    assert.ok(Math.abs(offset(0, 32) - offset(16, 32)) < 1e-8);
    for (let i = 0; i < 4; i++) assert.ok(state.bend[i] === -reverse.bend[i]);
    g.dispose();
  });

  it('combines impulses continuously, stays bounded and settles independently of frame rate', () => {
    const plate = shape(22, 'extraLight');
    const a = strike(plate);
    const b = strike(plate);
    for (let i = 0; i < 6; i++) a.advance(1 / 120);
    b.advance(0.05);
    assert.deepEqual(a.bend, b.bend);
    for (let i = 0; i < 80; i++) {
      const previous = a.bend.slice();
      a.hit(plate, plate.radius, i / 4, 1, false);
      assert.deepEqual(a.bend, previous);
      a.advance(1 / 60);
      const [x, y, z, w] = a.bend;
      assert.ok(Math.hypot(x, y) + Math.hypot(z, w) <= motion.MAX_BEND_RATIO * plate.radius + 1e-8);
    }
    for (let i = 0; i < 660; i++) a.advance(1 / 60);
    assert.deepEqual(a.bend, new Float32Array(4));
    assert.equal(Math.hypot(a.tilt.x, a.tilt.z), 0);
  });
});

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
  it('holds weight fixed across metals by changing the physical thickness', () => {
    const spec = specs.createSpec();
    const bronze = profile.deriveShape(spec);
    for (const alloy of catalog.ALLOY_IDS) {
      const shape = profile.deriveShape({ ...spec, alloy });
      assert.equal(shape.mass, bronze.mass);
      assert.ok(
        Math.abs(
          shape.edgeThickness * catalog.METALS[alloy].density -
            bronze.edgeThickness * catalog.METALS.b20.density
        ) < 1e-9
      );
    }
  });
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
      const mass = volume * catalog.METALS[spec.alloy].density;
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
  it('uses specimen mass until the diameter, type or weight class changes', () => {
    const spec = url.specFromQuery('?grams=1349&size=18&weight=heavy');
    assert.equal(spec.weight, 'extraLight');
    assert.equal(profile.deriveShape(spec).mass, 1.349);
    assert.deepEqual(url.specFromQuery(url.specToQuery(spec)), spec);
    for (const bad of ['-1349', 'NaN', 'Infinity', '5', '4000']) {
      assert.equal(url.specFromQuery(`?grams=${bad}`).grams, 0);
    }
    for (const patch of [{ diameter: 19 }, { type: 'splash' }, { weight: 'extraLight' }]) {
      const store = new ConfiguratorStore(spec);
      store.update({ hammerDepth: 0.6 });
      assert.equal(store.spec.grams, 1349);
      store.update(patch);
      assert.equal(store.spec.grams, 0);
      store.update(spec);
      assert.deepEqual(store.spec, spec);
      store.dispose();
    }
  });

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

describe('generateHammerBlows', () => {
  const blowsOf = (patch) => {
    const spec = { ...specs.createSpec('crash'), ...patch };
    const shape = profile.deriveShape(spec);
    return { spec, shape, blows: hammering.generateHammerBlows(spec, shape) };
  };
  const radii = ({ blows }) =>
    Array.from({ length: blows.count }, (_, i) =>
      Math.hypot(blows.data[i * hammering.BLOW_STRIDE], blows.data[i * hammering.BLOW_STRIDE + 1])
    );

  it('hammers the same cymbal for the same seed and a different one for another', () => {
    const a = blowsOf({ hammerSeed: 7 }).blows;
    const b = blowsOf({ hammerSeed: 7 }).blows;
    const c = blowsOf({ hammerSeed: 8 }).blows;
    assert.deepEqual(Array.from(a.data), Array.from(b.data));
    assert.notDeepEqual(Array.from(a.data.slice(0, 12)), Array.from(c.data.slice(0, 12)));
  });

  it('keeps every blow on the metal, and off the bell unless asked', () => {
    for (const hammerPattern of ['hand', 'rings', 'spokes']) {
      for (const hammerBell of [false, true]) {
        const run = blowsOf({ hammerPattern, hammerBell });
        const rs = radii(run);
        assert.ok(run.blows.count > 50, `${hammerPattern}: ${run.blows.count} blows`);
        assert.ok(Math.max(...rs) < run.shape.radius, hammerPattern);
        const inner = hammerBell ? run.shape.holeRadius : run.shape.bellRadius;
        assert.ok(Math.min(...rs) > inner, `${hammerPattern} bell=${hammerBell}: ${Math.min(...rs)}`);
        if (hammerBell)
          assert.ok(Math.min(...rs) < run.shape.bellRadius, `${hammerPattern}: bell untouched`);
      }
    }
  });

  it('lands within the blow counts reported for real cymbals and never exceeds the cap', () => {
    const typical = blowsOf({}).blows.count;
    assert.ok(typical > 300 && typical < 7000, `${typical}`);
    for (const type of catalog.CYMBAL_TYPE_IDS) {
      const spec = {
        ...specs.createSpec(type),
        diameter: catalog.CYMBAL_TYPES[type].maxDiameter,
        hammerDensity: 1,
        hammerSize: 0,
        hammerBell: true,
      };
      const blows = hammering.generateHammerBlows(spec, profile.deriveShape(spec));
      assert.ok(blows.count <= catalog.MAX_HAMMER_BLOWS, `${type}: ${blows.count}`);
      assert.equal(blows.data.length, blows.count * hammering.BLOW_STRIDE);
    }
  });

  it('adds blows with density and spaces hand blows apart', () => {
    const sparse = blowsOf({ hammerDensity: 0.1 }).blows.count;
    const dense = blowsOf({ hammerDensity: 0.9 }).blows.count;
    assert.ok(dense > sparse * 2, `${sparse} -> ${dense}`);

    const { blows } = blowsOf({ hammerDensity: 0.3 });
    let closest = Infinity;
    for (let i = 0; i < blows.count; i++) {
      for (let j = i + 1; j < blows.count; j++) {
        const dx = blows.data[i * 6] - blows.data[j * 6];
        const dz = blows.data[i * 6 + 1] - blows.data[j * 6 + 1];
        closest = Math.min(closest, Math.hypot(dx, dz));
      }
    }
    assert.ok(closest > blows.radius * 0.5, `closest pair ${closest} for radius ${blows.radius}`);
  });

  it('lays machine rings at constant radii', () => {
    const run = blowsOf({ hammerPattern: 'rings' });
    const rounded = new Set(radii(run).map((r) => Math.round(r * 500)));
    // Many blows share few radii, unlike hand hammering
    assert.ok(rounded.size < run.blows.count / 4, `${rounded.size} radii for ${run.blows.count} blows`);
  });

  it('returns no blows for a pressed cymbal', () => {
    assert.equal(blowsOf({ hammerPattern: 'none' }).blows.count, 0);
  });
});

describe('deriveSurface', () => {
  const of = (patch) => surface.deriveSurface({ ...specs.createSpec(), ...patch });

  it('makes bronze redder as the tin content drops', () => {
    const redness = (alloy) => {
      const [r, , b] = of({ alloy }).f0;
      return r / b;
    };
    assert.ok(redness('b8') > redness('b12'));
    assert.ok(redness('b12') > redness('b20'));
    assert.ok(redness('nickelSilver') < redness('b20'));
  });

  it('keeps the lobe wider across the grooves than along them', () => {
    for (const finish of catalog.FINISH_IDS) {
      const s = of({ finish });
      assert.ok(s.alphaRadial > s.alphaGroove, finish);
    }
  });

  it('polishes a brilliant finish and softens its grooves', () => {
    const traditional = of({});
    const brilliant = of({ finish: 'brilliant' });
    assert.ok(brilliant.alphaGroove < traditional.alphaGroove);
    assert.ok(brilliant.alphaRadial < traditional.alphaRadial);
    assert.ok(brilliant.top.slope < traditional.top.slope);
  });

  it('lathes each face on its own and limits coverage to the top', () => {
    const s = of({ latheTop: 'none', latheBottom: 'fine', latheCoverage: 'bands', latheRawBell: true });
    assert.equal(s.top.lathed, false);
    assert.equal(s.bottom.lathed, true);
    assert.equal(s.top.coverage, 2);
    assert.equal(s.bottom.coverage, 0);
    assert.equal(s.rawBell, true);
    assert.ok(s.bottom.pitch < of({ latheBottom: 'wide' }).bottom.pitch);
  });
});

describe('surface fields in the store and the link', () => {
  it('keeps the metalwork when the type changes', () => {
    const store = new ConfiguratorStore();
    store.update({ alloy: 'b8', finish: 'brilliant', hammerSeed: 42, profile: 0.9 });
    store.update({ type: 'ride' });
    assert.deepEqual(store.spec, {
      ...specs.createSpec('ride'),
      alloy: 'b8',
      finish: 'brilliant',
      hammerSeed: 42,
    });
  });

  it('round-trips the metalwork through the query string', () => {
    const spec = {
      ...specs.createSpec('china'),
      alloy: 'brass',
      hammerPattern: 'spokes',
      hammerDensity: 0.83,
      hammerSize: 0.07,
      hammerDepth: 1,
      hammerBell: true,
      hammerSeed: 9999,
      latheTop: 'skim',
      latheBottom: 'none',
      latheCoverage: 'edge',
      latheRawBell: true,
      finish: 'sandblasted',
    };
    assert.deepEqual(url.specFromQuery(url.specToQuery(spec)), spec);
    assert.equal(url.specToQuery({ ...specs.createSpec(), latheRawBell: true }), '?rawbell=1');
  });
});
