// Baku script: four synthetic, incomplete contacts, no scans. Each cell covers
// 38.4 mm, with 5–7 samples across a ridge. Dark margins isolate the mip chains.
const side = 1024;
const pixels = new Float32Array(side * side * 4);
let seed = 6294;
function random() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 4294967296;
}

function finger(cell, cx, cy, tilt, width, height, pitch, drag, strength) {
  const phase = random() * 6.28;
  const bend = random() * 0.6 - 0.3;
  for (let j = 0; j < 512; j++) {
    for (let i = 0; i < 512; i++) {
      const u = (i - 256) * 0.075 - cx;
      const v = (j - 256) * 0.075 - cy;
      const x = u * Math.cos(tilt) + v * Math.sin(tilt);
      const y = v * Math.cos(tilt) - u * Math.sin(tilt);
      const pressure = 1 - (x / width) ** 2 - (y / height) ** 2;
      if (pressure <= 0) continue;

      // A displaced loop with ridges opening out into arches near the fingertip.
      const a = x + bend * y + 0.38 * Math.sin(y * 0.69 + phase);
      const b = y * 0.72 + 1.8 * Math.sin(x * 0.25 + phase) + bend * 12;
      const d = Math.hypot(a, b) + 0.11 * Math.sin(2.4 * x + 0.31 * y) + 0.025 * random();
      const ridge = Math.sin((d * Math.PI * 2) / pitch);
      const slip = Math.min(1, drag * (y / height + 1));
      const oil = 0.16 + 0.25 * slip + (1 - slip) * Math.max(0, ridge + 0.22);
      const gaps = Math.sin(x * 1.3 + phase) * Math.cos(y * 1.1) + Math.sin(y * 0.43 + x * 0.53);
      const patch = Math.max(0, 0.56 + gaps * 0.28 + 0.4 * (random() - 0.5));
      const transfer = Math.min(1, pressure * 2) * strength * oil * patch;
      const px = i + (cell % 2) * 512;
      const py = j + Math.floor(cell / 2) * 512;
      const offset = ((side - 1 - py) * side + px) * 4;
      pixels.fill(Math.min(1, pixels[offset] + transfer), offset, offset + 3);
      pixels[offset + 3] = 1;
    }
  }
}

finger(0, -2, 1, -0.5, 9.5, 13, 0.49, 0.21, 1.15);
finger(1, -7, 3, 0.14, 6.2, 11, 0.42, 0.65, 1.1);
finger(1, 7, -2, 0.33, 6.8, 10.1, 0.44, 0.12, 0.86);
finger(2, 0, 0, 1.1, 8.3, 14, 0.47, 0.48, 1.25);
finger(3, -4, 2, -0.82, 8.2, 12, 0.51, 0.26, 1);
finger(3, 6, 0, -0.71, 6, 13, 0.42, 0.58, 0.68);

const image = D.images.new('Handling', side, side, { alpha: false, float_buffer: true });
image.colorspace_settings.name = 'Non-Color';
image.pixels.foreach_set(pixels);
C.scene.view_settings.view_transform = 'Raw';
C.scene.render.image_settings.file_format = 'PNG';
C.scene.render.image_settings.color_mode = 'BW';
C.scene.render.image_settings.color_depth = '8';
await ba.image.save({ image: image.name, path: 'public/textures/prints.png' });
D.images.remove(image);
