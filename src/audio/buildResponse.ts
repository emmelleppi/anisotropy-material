import type { ResponseCurve, ResponseEQ } from '@configurator/acousticMatch';
import type { AcousticModel } from '@configurator/acoustics';
import coefficients from './buildModel.json';

/** Multi-output ridge regression on the residual after Neural synthesis.
 * Rows: intercept, then buildFeatures in order. Columns: velocity, time, band. */
export function buildResponse(model: AcousticModel): ResponseEQ | undefined {
  const { build, type } = model;
  if (!build || type === 'hihat' || type === 'china') return;
  const { min, max, zones } = coefficients[type];
  // Limit the statistical correction to observed ranges. The underlying
  // physical model still follows the entire travel of every control.
  const x = build.map((v, i) => Math.max(min[i]!, Math.min(max[i]!, v)));
  const predict = (rows: number[][]): ResponseCurve => {
    let column = 0;
    const layer = () =>
      Array.from({ length: 6 }, () =>
        Array.from({ length: 7 }, () => {
          let db = rows[0]![column]!;
          for (let i = 0; i < x.length; i++) db += x[i]! * rows[i + 1]![column]!;
          column++;
          return Math.max(-18, Math.min(18, db));
        })
      );
    return { soft: layer(), middle: layer(), hard: layer() };
  };
  const eq: ResponseEQ = { softVelocity: 0.2, hardVelocity: 0.9, ...predict(zones[0]!) };
  if (zones[1]) eq.bow = predict(zones[1]);
  if (zones[2]) eq.bell = predict(zones[2]);
  return eq;
}
