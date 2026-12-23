import type { CymbalShape } from '@configurator/profile';
import { SCENE_CONFIG } from '../sceneConfig';

/** Two orientations of the same damped mode. An impulse changes only the
 * quadrature component, so a second strike never teleports the plate. */
class Mode {
  x = 0;
  z = 0;
  private qx = 0;
  private qz = 0;

  excite(angle: number, impulse: number): void {
    this.qx += impulse * Math.cos(angle);
    this.qz += impulse * Math.sin(angle);
  }

  advance(dt: number, frequency: number, decay: number): void {
    const phase = dt * frequency * 2 * Math.PI;
    const damping = Math.exp(-dt / decay);
    const c = damping * Math.cos(phase);
    const s = damping * Math.sin(phase);
    const { x, z } = this;
    this.x = c * x + s * this.qx;
    this.z = c * z + s * this.qz;
    this.qx = c * this.qx - s * x;
    this.qz = c * this.qz - s * z;
  }

  clear(): void {
    this.x = this.z = this.qx = this.qz = 0;
  }
}

/** Visual approximation of the slow bending envelope, independent of the
 * much higher frequencies in the audio renderer. The two angular harmonics
 * make the rim dip locally and rebound while the cup stays rigid. */
export class StrikeMotion {
  readonly tilt = new Mode();
  private readonly saddle = new Mode();
  private readonly third = new Mode();
  /** Metres at the rim: cos(2θ), sin(2θ), cos(3θ), sin(3θ). */
  readonly bend = new Float32Array(4);
  private age = Infinity;
  private frequency = 0;
  private decay = 0;
  private limit = 0;

  hit(shape: CymbalShape, r: number, angle: number, strength: number, underside: boolean): void {
    const { radius, bellRadius, holeRadius, edgeThickness, centerThickness } = shape;
    const fixed = Math.max(bellRadius, holeRadius);
    const span = radius - fixed;
    const contact = Math.max(0, Math.min(1, (r - fixed) / span));
    const impulse = underside ? -strength : strength;
    this.tilt.excite(angle, SCENE_CONFIG.strike.swayAngle * impulse * Math.min(1, r / radius));

    // Plate bending rate scales roughly as thickness / free span².
    // Both thicknesses already include the mass, alloy and taper.
    const thickness = (0.65 * edgeThickness + 0.35 * centerThickness) / 0.0009;
    const compliance = (span / 0.18) ** 2 / thickness;
    this.frequency = Math.max(3.6, Math.min(9, 5.4 / compliance));
    this.decay = Math.max(0.22, Math.min(0.6, 0.42 * Math.sqrt(compliance)));
    this.limit = radius * MAX_BEND_RATIO;
    const travel = Math.min(this.limit, (0.011 * compliance) / thickness);
    const dip = -impulse * contact * contact * travel;
    this.saddle.excite(2 * angle, 0.68 * dip);
    this.third.excite(3 * angle, 0.32 * dip);
    this.age = 0;
  }

  advance(dt: number): void {
    if (this.age === Infinity) return;
    const { swayDecay, swayFrequency } = SCENE_CONFIG.strike;
    this.age += dt;
    if (this.age >= 8 * swayDecay) {
      this.clear();
      return;
    }
    this.tilt.advance(dt, swayFrequency, swayDecay);
    if (this.age >= 8 * this.decay) {
      this.saddle.clear();
      this.third.clear();
      this.bend.fill(0);
      return;
    }
    this.saddle.advance(dt, this.frequency, this.decay);
    this.third.advance(dt, this.frequency * 1.59, this.decay * 0.63);
    const a = this.saddle;
    const b = this.third;
    const peak = Math.hypot(a.x, a.z) + Math.hypot(b.x, b.z);
    const scale = peak > this.limit ? this.limit / peak : 1;
    this.bend[0] = a.x * scale;
    this.bend[1] = a.z * scale;
    this.bend[2] = b.x * scale;
    this.bend[3] = b.z * scale;
  }

  clear(): void {
    this.age = Infinity;
    this.tilt.clear();
    this.saddle.clear();
    this.third.clear();
    this.bend.fill(0);
  }
}

export const MAX_BEND_RATIO = 0.09;
