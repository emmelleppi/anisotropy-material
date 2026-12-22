// Baku script (ba script -). A seamless 40 mm swatch of pressed wool. Lay curved
// fibres across each other in successive layers, filtering each stroke into texels.
const side = 512;
const mask = side - 1;
const density = new Float32Array(side * side);
let seed = 937;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}

for (let strand = 0; strand < 28800; strand++) {
  let x = random() * side;
  let y = random() * side;
  let angle = random() * Math.PI * 2;
  const curl = (random() - 0.5) * 0.14;
  const length = 9 + random() * 52;
  const tone = (random() - 0.5) * 0.56;
  for (let i = 0; i < length; i++) {
    angle += curl + (random() - 0.5) * 0.15;
    x += Math.cos(angle) * 0.8;
    y += Math.sin(angle) * 0.8;
    const u = Math.floor(x);
    const v = Math.floor(y);
    for (let j = v; j <= v + 1; j++) {
      for (let k = u; k <= u + 1; k++) {
        density[(j & mask) * side + (k & mask)] += tone * (1 - Math.abs(x - k)) * (1 - Math.abs(y - j));
      }
    }
  }
}

const pixels = new Float32Array(side * side * 4);
for (let i = 0; i < density.length; i++) {
  pixels.fill(Math.min(1, Math.max(0, 0.5 + density[i])), i * 4, i * 4 + 3);
  pixels[i * 4 + 3] = 1;
}
const image = D.images.new('Pressed wool', side, side, { alpha: false, float_buffer: true });
image.colorspace_settings.name = 'Non-Color';
image.pixels.foreach_set(pixels);
C.scene.view_settings.view_transform = 'Raw';
C.scene.render.image_settings.file_format = 'PNG';
C.scene.render.image_settings.color_mode = 'BW';
C.scene.render.image_settings.color_depth = '8';
await ba.image.save({ image: image.name, path: 'public/textures/felt.png' });
D.images.remove(image);
