import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer } from 'vite';

let vite;
let manifest;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  manifest = await vite.ssrLoadModule('/src/engine/assets/AssetManifest.ts');
});

after(async () => {
  await vite?.close();
});

/** Normalized u16 storage, read back like `THREE.BufferAttribute.getComponent`. */
function attribute(size, rows) {
  const data = Uint16Array.from(rows.flat(), (v) => Math.round(v * 65535));
  return { count: rows.length, getComponent: (i, c) => data[i * size + c] / 65535 };
}

function packed(name, component, min, max) {
  return {
    name,
    kind: 'bake',
    components: 1,
    range: { min: [min], max: [max] },
    vertexAttribute: {
      semantic: '_PACK1',
      threeName: '_pack1',
      type: 'VEC4',
      component,
      componentType: 'UNSIGNED_SHORT',
      encoded: true,
    },
    texture: null,
  };
}

// Same shape as Forge's `hero-bake`: vector layers are split into scalars inside a pack.
const mesh = {
  node: 'hero',
  layers: [
    packed('daoN.x', 0, 0, 0.5),
    packed('daoN.y', 1, 0, 0.5),
    packed('daoN.z', 2, 0, 0.5),
    packed('thickness', 3, 0.05, 0.25),
    {
      name: 'dthP',
      kind: 'bake',
      components: 3,
      range: { min: [1, 2, 3], max: [3, 6, 9] },
      vertexAttribute: {
        semantic: '_DTHP',
        threeName: '_dthp',
        type: 'VEC3',
        component: 0,
        componentType: 'FLOAT',
        encoded: false,
      },
      texture: null,
    },
  ],
};
const attributes = {
  _pack1: attribute(4, [
    [0, 0.2, 1, 0],
    [1, 0.5, 0, 0.25],
  ]),
  _dthp: attribute(3, [
    [0.1, 0.2, 0.3],
    [0.4, 0.5, 0.6],
  ]),
};
const decode = (name, source = attributes) =>
  manifest.decodeManifestLayer(mesh, name, (threeName) => source[threeName]);

function assertClose(actual, expected) {
  assert.equal(actual.length, expected.length);
  expected.forEach((v, i) => {
    assert.ok(Math.abs(actual[i] - v) < 1e-5, `[${i}] ${actual[i]} != ${v}`);
  });
}

describe('AssetManifest v1 range decoding', () => {
  it('applies the range of packed scalars and regroups split vectors', () => {
    assertClose(decode('thickness'), [0.05, 0.1]);
    assertClose(decode('daoN'), [0, 0.1, 0.5, 0.5, 0.25, 0]);
    assertClose(decode('daoN.y'), [0.1, 0.25]);
  });

  it('leaves values untouched when the attribute is not encoded', () => {
    assertClose(decode('dthP'), [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
  });

  it('returns null for missing layers, attributes and texture-only layers', () => {
    assert.equal(decode('daoP'), null);
    assert.equal(decode('thickness', {}), null);
    const textureOnly = { ...packed('ao', 0, 0, 1), vertexAttribute: null };
    assert.equal(manifest.resolveManifestLayer({ node: 'x', layers: [textureOnly] }, 'ao'), null);
  });

  it('accepts only version 1 manifests', () => {
    assert.equal(manifest.isAssetManifest({ kind: 'asset-manifest', version: 1, meshes: [] }), true);
    assert.equal(manifest.isAssetManifest({ kind: 'asset-manifest', version: 2, meshes: [] }), false);
    assert.equal(manifest.isAssetManifest(null), false);
  });
});
