import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, it } from 'node:test';
import { Quaternion, Texture, Vector3 } from 'three/webgpu';
import { createServer } from 'vite';

let vite;
let gltf;
let GltfAssetLoader;
let studio;

before(async () => {
  vite = await createServer({ server: { middlewareMode: true }, logLevel: 'silent' });
  ({ GltfAssetLoader } = await vite.ssrLoadModule('/src/engine/backends/three-webgpu/GltfLoader.ts'));
  studio = await vite.ssrLoadModule('/src/scenes/cymbal/studio.ts');
  const bytes = await readFile(new URL('../public/models/stand.glb', import.meta.url));
  gltf = await new GltfAssetLoader().parse(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
  );
  GltfAssetLoader.stripThreeMaterials(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
});

after(async () => {
  if (gltf) GltfAssetLoader.disposeHierarchy(gltf.scene);
  await vite.close();
});

it('preserves the stand material IDs, felt weights and three floor contacts after compression', () => {
  const parts = new Set();
  const contacts = new Set();
  const point = new Vector3();
  let triangles = 0;
  gltf.scene.traverse((mesh) => {
    if (!mesh.isMesh) return;
    const { color, position } = mesh.geometry.attributes;
    triangles += mesh.geometry.index.count / 3;
    let compression = 0;
    for (let i = 0; i < position.count; i++) {
      const part = color.getX(i) * 5;
      parts.add(part);
      if (part !== 1) assert.equal(color.getZ(i), 0);
      compression = Math.max(compression, color.getZ(i));
      if (mesh.parent.name !== 'base') continue;
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      assert.ok(point.y > -0.00002);
      if (point.y > 0.00002) continue;
      assert.equal(part, 5);
      const foot = studio.STAND_FEET.findIndex(([x, z]) => Math.hypot(x - point.x, z - point.z) < 0.028);
      assert.ok(foot >= 0);
      contacts.add(foot);
    }
    assert.equal(compression, mesh.parent.name === 'base' ? 0 : 1);
  });
  assert.deepEqual(parts, new Set([0, 1, 2, 3, 4, 5]));
  assert.equal(contacts.size, 3);
  assert.ok(
    triangles <= 92376 / 2,
    'The flat base stand must save at least 50% of the original triangles'
  );
});

it('seats both felts on the hole and keeps the stand fixed when struck', async () => {
  const { createCymbalMount } = await vite.ssrLoadModule('/src/scenes/cymbal/mount.ts');
  const { normalizeSpec } = await vite.ssrLoadModule('/src/configurator/CymbalSpec.ts');
  const { deriveShape } = await vite.ssrLoadModule('/src/configurator/profile.ts');
  const shapes = [
    { type: 'splash', diameter: 8 },
    { type: 'ride', diameter: 24, bellHeight: 1, bellSize: 1, profile: 1 },
    { type: 'ride', bellShape: 'none' },
  ].map((spec) => deriveShape(normalizeSpec(spec)));
  const map = new Texture();
  const mount = createCymbalMount(map, gltf.scene, shapes[0], map, map);
  const [top, seat, base] = ['top', 'seat', 'base'].map((name) => mount.group.getObjectByName(name));
  for (const shape of shapes) {
    mount.setShape(shape);
    mount.setTilt(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.16));
    const height = shape.height(shape.holeRadius);
    const half = shape.thickness(shape.holeRadius) / 2;
    assert.equal(top.position.y, height + half);
    assert.equal(seat.position.y, height - half);
    assert.equal(base.position.y, -studio.FLOOR_DEPTH);
    assert.equal(mount.group.quaternion.w, 1);
  }
  mount.dispose();
  map.dispose();
  assert.equal(gltf.scene.getObjectsByProperty('isMesh', true).length, 3);
});
