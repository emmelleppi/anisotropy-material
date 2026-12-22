import { MAX_HAMMER_BLOWS } from '@configurator/catalog';
import { BLOW_STRIDE, type HammerBlows } from '@configurator/hammering';
import { attribute, cos, Fn, float, length, positionGeometry, sin, uv, vec2, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';

/**
 * Stamps the hammer blows of a cymbal into a top-down height map: one instanced quad per blow,
 * combined with MAX blending so overlapping blows merge into one dimple instead of adding up.
 * A plain render pass, so it behaves the same on WebGPU and on the WebGL2 fallback.
 *
 * The map stores depth relative to the deepest blow in R, from 0 (untouched) to 1.
 */
export class HammerBake {
  readonly target: THREE.RenderTarget;
  /** One texel in UV units */
  readonly texel: number;

  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material = new THREE.MeshBasicNodeMaterial();
  private readonly mesh: THREE.Mesh;
  /** u, v, radius (UV units), relative depth */
  private readonly blowA = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HAMMER_BLOWS * 4), 4);
  /** aspect, rotation */
  private readonly blowB = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HAMMER_BLOWS * 2), 2);

  constructor(size: number, anisotropy: number) {
    this.texel = 1 / size;
    this.target = new THREE.RenderTarget(size, size, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.target.texture.colorSpace = THREE.NoColorSpace;
    this.target.texture.anisotropy = anisotropy;

    const quad = new THREE.PlaneGeometry(2, 2);
    this.geometry.setIndex(quad.getIndex());
    this.geometry.setAttribute('position', quad.getAttribute('position'));
    this.geometry.setAttribute('uv', quad.getAttribute('uv'));
    this.geometry.setAttribute('blowA', this.blowA);
    this.geometry.setAttribute('blowB', this.blowB);
    this.geometry.instanceCount = 0;

    const a = attribute('blowA', 'vec4');
    const b = attribute('blowB', 'vec2');
    this.material.positionNode = Fn(() => {
      const local = positionGeometry.xy.mul(vec2(a.z.mul(b.x), a.z));
      const c = cos(b.y);
      const s = sin(b.y);
      const turned = vec2(local.x.mul(c).sub(local.y.mul(s)), local.x.mul(s).add(local.y.mul(c)));
      return vec3(a.xy.add(turned), 0.0);
    })();
    this.material.colorNode = Fn(() => {
      // Hand strikes land obliquely: move the deepest point and flatten one shoulder.
      // A circular machine die (aspect 1) retains its symmetric profile.
      const q = uv().mul(2.0).sub(1.0);
      const falloff = length(q).min(1).pow(2).oneMinus();
      const lean = b.x
        .sub(1)
        .mul(sin(b.y.mul(7)))
        .mul(0.61)
        .mul(falloff);
      const warped = vec2(q.x.add(lean), q.y.mul(lean.mul(q.x).add(1)));
      const d = length(warped).min(1.0);
      const bowl = float(1.0).sub(d.mul(d));
      return vec3(a.w.mul(bowl).mul(bowl));
    })();
    this.material.blending = THREE.CustomBlending;
    this.material.blendEquation = THREE.MaxEquation;
    this.material.blendSrc = THREE.OneFactor;
    this.material.blendDst = THREE.OneFactor;
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.material.side = THREE.DoubleSide;

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.scene.background = new THREE.Color(0x000000);
  }

  /** Re-stamps the map. `cymbalRadius` in metres maps the blows onto the top-down UVs of the mesh. */
  render(renderer: THREE.WebGPURenderer, blows: HammerBlows, cymbalRadius: number): void {
    const a = this.blowA.array as Float32Array;
    const b = this.blowB.array as Float32Array;
    const count = Math.min(blows.count, MAX_HAMMER_BLOWS);
    const inv = 1 / (cymbalRadius * 2);
    for (let i = 0; i < count; i++) {
      const o = i * BLOW_STRIDE;
      a[i * 4] = blows.data[o]! * inv + 0.5;
      a[i * 4 + 1] = 0.5 - blows.data[o + 1]! * inv;
      a[i * 4 + 2] = blows.data[o + 2]! * inv;
      a[i * 4 + 3] = blows.data[o + 3]!;
      b[i * 2] = blows.data[o + 4]!;
      b[i * 2 + 1] = blows.data[o + 5]!;
    }
    this.blowA.needsUpdate = true;
    this.blowB.needsUpdate = true;
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;

    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(previous);
  }

  dispose(): void {
    this.target.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
