import response from './responseNet.json';
import network from './washNet.json';

// Dequantize once per worker. Output rows are contiguous.
const decode = (net: typeof network) =>
  net.map(({ weights, bias, scale }) => {
    const width = weights.length / bias.length;
    return {
      width,
      bias,
      weights: Float32Array.from(weights, (w, i) => w * scale[Math.floor(i / width)]!),
    };
  });

const washLayers = decode(network);
const responseLayers = decode(response);

function linear(layers: typeof washLayers, index: number, input: Float32Array, out: Float32Array): void {
  const { weights, bias, width } = layers[index]!;
  let k = 0;
  for (let row = 0; row < bias.length; row++) {
    let sum = bias[row]!;
    for (let i = 0; i < width; i++) sum += weights[k++]! * input[i]!;
    out[row] = index === 2 ? sum : Math.tanh(sum);
  }
}

function infer(
  layers: typeof washLayers,
  t: number,
  input: Float32Array,
  a: Float32Array,
  b: Float32Array,
  bands: Float32Array
): void {
  input[13] = Math.log1p(40 * t) / 3 - 1;
  input[14] = t / 2.5 - 1;
  input[15] = Math.exp(-24 * t);
  input[16] = Math.exp(-3 * t);
  linear(layers, 0, input, a);
  linear(layers, 1, a, b);
  linear(layers, 2, b, bands);
}

function condition(input: Float32Array, weights: Float32Array): number {
  let power = 0;
  for (let j = 0; j < 13; j++) power += weights[j]! ** 2;
  if (power) for (let j = 0; j < 13; j++) input[j] = weights[j]! ** 2 / power;
  return power;
}

/** Generate new 64-band noise powers from continuous articulation weights.
 * The network is evaluated on the STFT clock, before the shell's frequency
 * warp and the drive-dependent time warp. No recorded wash is used here. */
export function neuralPower(weights: Float32Array): Float32Array {
  const input = new Float32Array(17);
  const a = new Float32Array(48);
  const b = new Float32Array(48);
  const bands = new Float32Array(64);
  const result = new Float32Array(470 * 64);
  const power = condition(input, weights);
  if (!power) return result;
  for (let frame = 0; frame < 470; frame++) {
    const t = (frame * 256) / 24000;
    infer(washLayers, t, input, a, b, bands);
    for (let j = 0; j < 64; j++) {
      const amplitude = (2 ** Math.min(16, Math.max(0, bands[j]!)) - 1) / 262144;
      result[frame * 64 + j] = power * amplitude * amplitude;
    }
  }
  return result;
}

/** Reconstruct the filter bank used in train_response.py. Interpolated
 * gains return to unity after the two-second observation window. */
export function shapeResponse(out: Float32Array, weights: Float32Array, rate: number): void {
  const input = new Float32Array(17);
  if (!condition(input, weights)) return;
  // The transposed splash has no matched reference. Exclude its share.
  const strength = Math.max(0, 1 - input[6]! - input[11]!);
  if (strength < 1e-6) return;
  input[6] = input[11] = 0;
  for (let j = 0; j < 13; j++) input[j]! /= strength;
  const a = new Float32Array(24);
  const b = new Float32Array(24);
  const gains = new Float32Array(3);
  const lowAlpha = 1 - Math.exp((-2 * Math.PI * 500) / rate);
  const midAlpha = 1 - Math.exp((-2 * Math.PI * 2200) / rate);
  let low = 0,
    mid = 0,
    l = 1,
    m = 1,
    h = 1,
    start = 0;
  for (let i = 0; i <= 21 && start < out.length; i++) {
    const time = i === 0 ? 0.015 : i === 21 ? 2.45 : (i - 0.5) / 10;
    if (i === 21) gains.fill(1);
    else {
      infer(responseLayers, time, input, a, b, gains);
      for (let j = 0; j < 3; j++) gains[j] = 10 ** (strength * 0.4 * Math.tanh(gains[j]!));
    }
    if (!i) {
      l = gains[0]!;
      m = gains[1]!;
      h = gains[2]!;
    }
    const end = Math.round(time * rate);
    const dl = (gains[0]! - l) / (end - start),
      dm = (gains[1]! - m) / (end - start),
      dh = (gains[2]! - h) / (end - start);
    for (; start < end && start < out.length; start++) {
      const sample = out[start]!;
      low += lowAlpha * (sample - low);
      mid += midAlpha * (sample - mid);
      out[start] = low * l + (mid - low) * m + (sample - mid) * h;
      l += dl;
      m += dm;
      h += dh;
    }
  }
}
