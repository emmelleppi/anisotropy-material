import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/**
 * Scalar CPU reference for `docs/techniques/animated-thickness-pca.md`.
 * Self-contained on purpose: the byte layout is experimental, so nothing here is exported or used at runtime.
 */

const CHANNELS = 13;
const GROUPS = 3;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function unpackBinding(a, b, anchors) {
  // `>>>` matters: bit 31 is set as soon as id1 >= 32768 or w1 >= 128.
  const ids = [a & 0xffff, a >>> 16, b & 0xffff];
  const w0 = (b >>> 16) & 0xff;
  const w1 = b >>> 24;
  if (ids.some((id) => id >= anchors)) throw new RangeError(`Anchor out of range: ${ids}`);
  if (w0 + w1 > 255) throw new RangeError(`Weights exceed 255: ${w0} + ${w1}`);
  return { ids, weights: [w0, w1, 255 - w0 - w1] };
}

/** Keys `intro .. intro + loop - 1` repeat; the closing key aliases the first one of the loop. */
function sampleKeys({ rate, introSec, periodSec, loop }, time) {
  const intro = introSec * rate;
  const key =
    time < introSec ? Math.max(0, time * rate) : intro + (((time - introSec) / periodSec) % 1) * loop;
  const lo = Math.min(intro + loop - 1, Math.floor(key));
  return { lo, hi: lo + 1 === intro + loop ? intro : lo + 1, t: key - lo };
}

function decodeVertex({ view, offsets, anchors, modes }, vertex, { lo, hi, t }) {
  const u32 = (i) => view.getUint32(offsets.mapping + 4 * i, true);
  const f32 = (offset, i) => view.getFloat32(offset + 4 * i, true);
  const { ids, weights } = unpackBinding(u32(2 * vertex), u32(2 * vertex + 1), anchors);

  return Array.from({ length: CHANNELS }, (_, c) => {
    const group = Math.floor(c / 6);
    const low = f32(offsets.ranges, c);
    const high = f32(offsets.ranges, CHANNELS + c);
    let value = 0;
    ids.forEach((anchor, i) => {
      const at = anchor * CHANNELS + c;
      let s = view.getUint16(offsets.mean + 2 * at, true) / 65535;
      for (let m = 0; m < modes; m++) {
        const k = group * modes + m;
        const a = f32(offsets.coefficients, lo * GROUPS * modes + k);
        const b = f32(offsets.coefficients, hi * GROUPS * modes + k);
        s += (a + t * (b - a)) * view.getInt8(offsets.basis + m * anchors * CHANNELS + at);
      }
      const v = clamp01(s);
      value += (weights[i] / 255) * (low + (high - low) * (c < 9 ? v * v : v));
    });
    return c < 9 ? value : clamp01(value);
  });
}

/** Synthetic case `optics-math-01`: 1 vertex, 4 anchors, 1 mode per group, 2 keys. Rows are [anchor, channel, value]. */
function syntheticPayload() {
  const anchors = 4;
  const modes = 1;
  const keys = 2;
  const cells = anchors * CHANNELS;
  const offsets = { mapping: 0, mean: 8, basis: 8 + 2 * cells };
  offsets.coefficients = offsets.basis + modes * cells;
  offsets.ranges = offsets.coefficients + 4 * keys * GROUPS * modes;
  const view = new DataView(new ArrayBuffer(offsets.ranges + 8 * CHANNELS));

  [65536, 1714618370].forEach((word, i) => {
    view.setUint32(offsets.mapping + 4 * i, word, true);
  });
  view.setUint16(offsets.mean + 2 * CHANNELS, 65535, true); // anchor 1, channel 0
  for (const [anchor, channel, value] of [
    [0, 0, 2],
    [1, 0, -1],
    [2, 0, 1],
    [0, 6, 2],
    [1, 6, 4],
    [0, 9, 2],
    [1, 9, 4],
    [0, 12, 3],
    [1, 12, 1],
  ]) {
    view.setInt8(offsets.basis + anchor * CHANNELS + channel, value);
  }
  [0, 0, 0, 0.5, 0.25, 1].forEach((value, i) => {
    view.setFloat32(offsets.coefficients + 4 * i, value, true);
  });
  for (const [channel, low, high] of [
    [0, 0, 2],
    [6, 1, 5],
    [9, 0, 1],
    [12, 0, 2],
  ]) {
    view.setFloat32(offsets.ranges + 4 * channel, low, true);
    view.setFloat32(offsets.ranges + 4 * (CHANNELS + channel), high, true);
  }
  return { view, offsets, anchors, modes };
}

describe('Animated thickness PCA (recipe reference)', () => {
  it('decodes the synthetic bytes at and between keys', () => {
    const payload = syntheticPayload();
    assert.ok(Object.values(payload.offsets).every((offset) => offset % 4 === 0));
    // Channel 0 dips at t = 0.5: coefficients are interpolated, not decoded distances.
    // Channel 12 is 0.8 there: clamping each anchor to 1 before blending would give 0.6.
    for (const [t, expected] of [
      [0, [0.8, 1, 0, 0]],
      [0.5, [0.6, 1.45, 0.25, 0.8]],
      [1, [0.8, 2.8, 0.5, 1]],
    ]) {
      const out = decodeVertex(payload, 0, { lo: 0, hi: 1, t });
      [0, 6, 9, 12].forEach((channel, i) => {
        assert.ok(
          Math.abs(out[channel] - expected[i]) <= 1e-6,
          `t=${t} channel ${channel}: ${out[channel]}`
        );
      });
    }
  });

  it('unpacks words with the sign bit set', () => {
    assert.deepEqual(unpackBinding(0x9c400001, 0xc80a0002, 65536), {
      ids: [1, 40000, 2],
      weights: [10, 200, 45],
    });
  });

  it('rejects out-of-range anchors and weights above 255', () => {
    assert.throws(() => unpackBinding(4, 0, 4), /Anchor out of range/);
    assert.throws(() => unpackBinding(0, (100 << 24) | (200 << 16), 4), /Weights exceed 255/);
  });

  it('wraps the last stored key onto the start of the loop', () => {
    const clock = { rate: 30, introSec: 1, periodSec: 1.01, loop: 30 };
    const last = sampleKeys(clock, 1 + (1.01 * 29.5) / 30);
    assert.deepEqual([last.lo, last.hi], [59, 30]);
    assert.ok(Math.abs(last.t - 0.5) < 1e-9);
    assert.deepEqual(sampleKeys(clock, 1), { lo: 30, hi: 31, t: 0 });
    assert.deepEqual(sampleKeys(clock, -1), { lo: 0, hi: 1, t: 0 });
  });
});
