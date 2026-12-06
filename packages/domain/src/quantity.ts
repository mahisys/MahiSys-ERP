/**
 * Quantity helpers.
 *
 * Quantities are plain JS numbers carried to 4 decimal places (matching the
 * `numeric(18,4)` columns in the database). Whenever exact arithmetic on a
 * quantity is needed (for example quantity × rate in paise) it is converted to
 * "quantity units": an integer bigint scaled by 10^4.
 */

/** Number of decimal places carried on quantities. */
export const QTY_DECIMALS = 4;
/** Scale factor between a quantity and its integer "quantity units". */
export const QTY_SCALE = 10_000;
export const QTY_SCALE_BIG = 10_000n;

/**
 * Round a quantity to 4 decimal places, half away from zero.
 * Uses decimal-string shifting so 1.00005 rounds to 1.0001 (plain
 * `Math.round(x * 1e4)` would give 1.0000 because of binary representation).
 */
export function roundQty(n: number): number {
  if (!Number.isFinite(n)) throw new RangeError(`roundQty: not a finite number: ${n}`);
  if (n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  const s = String(abs);
  let r: number;
  if (s.includes('e')) {
    r = Math.round(abs * QTY_SCALE) / QTY_SCALE;
  } else {
    r = Number(`${Math.round(Number(`${s}e${QTY_DECIMALS}`))}e-${QTY_DECIMALS}`);
  }
  return r === 0 ? 0 : sign * r;
}

/** Convert a quantity to integer quantity units (qty × 10^4) after rounding to 4 dp. */
export function toQtyUnits(qty: number): bigint {
  const r = roundQty(qty);
  // r has at most 4 decimals, so this product is an integer up to float noise.
  return BigInt(Math.round(r * QTY_SCALE));
}

/** Convert integer quantity units back to a quantity number. */
export function fromQtyUnits(units: bigint): number {
  return roundQty(Number(units) / QTY_SCALE);
}
