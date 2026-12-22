/**
 * Synthetic scenes for `check-passes.mjs`. Served by Vite, runs in the page: each rig owns a canvas and a
 * `ThreeWebGPUBackend`, renders on request and reads the canvas back.
 */
import { ThreeWebGPUBackend } from '@backends/three-webgpu/ThreeWebGPUBackend';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

export { THREE, TSL };

/** Neutral grade: what the scene writes reaches the canvas through tone mapping only. */
const PLAIN = {
  bloomStrength: 0,
  vignetteStrength: 0,
  tintStrength: 0,
  ditherStrength: 0,
  saturation: 1,
  contrast: 1,
};

export async function createRig({ width = 640, height = 360, profile = {}, ...options } = {}) {
  const canvas = document.body.appendChild(document.createElement('canvas'));
  const backend = new ThreeWebGPUBackend();
  await backend.init({ canvas, forceWebGL: false, aaMode: 'none', bloomMode: 'none', ...options });
  backend.resize({
    cssWidth: width,
    cssHeight: height,
    dpr: 1,
    dprWidth: width,
    dprHeight: height,
    renderWidth: width,
    renderHeight: height,
    aspect: width / height,
    isMobileLayout: false,
  });
  Object.assign(backend.defaultPostProfile, PLAIN, profile);
  backend.scene.background = new THREE.Color(0);
  const { camera } = backend.cameraRig;
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  let frame = 0;

  return {
    width,
    height,
    backend,
    camera,
    scene: backend.scene,
    profile: backend.defaultPostProfile,
    add(geometry, colorNode) {
      const material = new THREE.MeshBasicNodeMaterial();
      material.colorNode = colorNode;
      const mesh = new THREE.Mesh(geometry, material);
      backend.scene.add(mesh);
      return mesh;
    },
    /** Renders `count` frames and returns the RGBA bytes of the last one. */
    async render(count = 3, onFrame) {
      for (let i = 0; i < count; i++) {
        await new Promise(requestAnimationFrame);
        onFrame?.(i);
        camera.updateMatrixWorld();
        backend.preUpdate(1 / 60, ++frame / 60);
        backend.render(1 / 60);
      }
      context.drawImage(canvas, 0, 0);
      return context.getImageData(0, 0, width, height).data;
    },
    /** Mean red of the 9x9 pixels around a world position. */
    average(pixels, x, y, z) {
      const at = new THREE.Vector3(x, y, z).project(camera);
      const px = Math.round(((at.x + 1) / 2) * width);
      const py = Math.round(((1 - at.y) / 2) * height);
      let sum = 0;
      for (let j = -4; j <= 4; j++) {
        for (let i = -4; i <= 4; i++) sum += pixels[4 * ((py + j) * width + px + i)];
      }
      return sum / 81;
    },
    darkest(pixels) {
      let min = 255;
      for (let i = 0; i < pixels.length; i += 4) min = Math.min(min, pixels[i]);
      return min;
    },
    total(pixels) {
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
      return sum;
    },
    /** Box filter from a rig rendered `scale` times larger. */
    downsample(pixels, scale) {
      const [w, h] = [width / scale, height / scale];
      const result = new Float32Array(w * h * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const to = 4 * (Math.floor(y / scale) * w + Math.floor(x / scale));
          for (let c = 0; c < 4; c++) result[to + c] += pixels[4 * (y * width + x) + c] / scale ** 2;
        }
      }
      return result;
    },
    dispose() {
      backend.dispose();
      canvas.remove();
    },
  };
}

/** Root mean square of the RGB differences. */
export function rms(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum / (a.length * 0.75));
}
