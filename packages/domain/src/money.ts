/**
 * Money helpers. ALL money is integer paise as `bigint` (1 rupee = 100 paise).
 *
 * Rounding convention used across the whole package: **half-up, meaning half
 * away from zero** (2.5 → 3, −2.5 → −3). Every place that divides money calls
 * `roundHalfUp` explicitly so the rounding point is visible in the code.
 */
import { QTY_SCALE_BIG, toQtyUnits } from './quantity';

/** Scale used to carry percentages with up to 4 decimals as integers. */
export const PERCENT_SCALE = 10_000n;

/**
 * Divide `numerator / denominator` and round half away from zero.
 * Works for any signs; throws on a zero denominator.
 */
export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError('roundHalfUp: division by zero');
  let n = numerator;
  let d = denominator;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const negative = n < 0n;
  const absN = negative ? -n : n;
  const q = absN / d;
  const r = absN % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** Convert a percentage (up to 4 decimals, e.g. 2.5, 0.1125) to an integer scaled by 10^4. */
export function percentToScaled(percent: number): bigint {
  if (!Number.isFinite(percent)) throw new RangeError(`Invalid percent: ${percent}`);
  const scaled = Math.round(percent * Number(PERCENT_SCALE));
  if (Math.abs(scaled - percent * Number(PERCENT_SCALE)) > 1e-6 * Math.max(1, Math.abs(scaled))) {
    throw new RangeError(`Percent ${percent} has more than 4 decimal places`);
  }
  return BigInt(scaled);
}

/**
 * `percent`% of `amount`, rounded half-up to the paisa.
 * Computed entirely in bigint: amount × (percent × 10^4) / (100 × 10^4).
 */
export function pct(amount: bigint, percent: number): bigint {
  return roundHalfUp(amount * percentToScaled(percent), 100n * PERCENT_SCALE);
}

/** quantity × rate (paise per unit), rounded half-up to the paisa. */
export function mulQtyRate(qty: number, ratePaise: bigint): bigint {
  return roundHalfUp(toQtyUnits(qty) * ratePaise, QTY_SCALE_BIG);
}

/**
 * Parse rupees into paise. Accepts a number (e.g. 1234.5) or a string
 * ("1,234.50", "₹ 12,34,567.89", "-10"). More than 2 decimals are rounded
 * half-up to the paisa.
 */
export function rupeesToPaise(n: number | string): bigint {
  let s: string;
  if (typeof n === 'number') {
    if (!Number.isFinite(n)) throw new RangeError(`rupeesToPaise: invalid number ${n}`);
    // toFixed(6) avoids exponent notation and keeps enough precision for paise rounding.
    s = n.toFixed(6);
  } else {
    s = n.replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, '');
  }
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) {
    throw new RangeError(`rupeesToPaise: cannot parse "${String(n)}"`);
  }
  const negative = m[1] === '-';
  const intPart = BigInt(m[2] === '' ? '0' : m[2]);
  const frac = m[3] ?? '';
  const fracDigits = frac.padEnd(2, '0');
  let paise = intPart * 100n + BigInt(fracDigits.slice(0, 2));
  // Half-up on the remaining digits (only the third digit decides: >=5 rounds up).
  if (fracDigits.length > 2 && Number(fracDigits[2]) >= 5) paise += 1n;
  return negative ? -paise : paise;
}

/** Paise to rupees as a JS number (for display/serialisation only, never for arithmetic). */
export function paiseToRupees(paise: bigint): number {
  return Number(paise) / 100;
}

/** Paise to an exact decimal rupee string with 2 decimals, e.g. 12345n → "123.45", -5n → "-0.05". */
export function paiseToDecimalString(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const s = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return negative ? `-${s}` : s;
}

/** Indian digit grouping of a non-negative integer string: 1234567 → "12,34,567". */
export function groupIndian(intDigits: string): string {
  if (intDigits.length <= 3) return intDigits;
  const last3 = intDigits.slice(-3);
  let rest = intDigits.slice(0, -3);
  const groups: string[] = [];
  while (rest.length > 2) {
    groups.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest.length > 0) groups.unshift(rest);
  return `${groups.join(',')},${last3}`;
}

/** Format a non-negative scaled integer `value / 10^decimals` with Indian grouping. */
function formatScaled(value: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const intPart = groupIndian((value / scale).toString());
  if (decimals === 0) return intPart;
  return `${intPart}.${(value % scale).toString().padStart(decimals, '0')}`;
}

export interface FormatINROptions {
  /** Compact lakh/crore form: "₹4.82 Cr", "₹18.4 L". */
  compact?: boolean;
  /** Decimal places (0–2 for full form; for compact, fixed decimals instead of 3 significant digits). */
  decimals?: number;
}

const PAISE_PER_LAKH = 10_000_000n; // 1,00,000 rupees
const PAISE_PER_CRORE = 1_000_000_000n; // 1,00,00,000 rupees

/**
 * Format paise as Indian rupees with lakh/crore grouping.
 *  - full:    formatINR(123456789n) → "₹12,34,567.89"
 *  - compact: ≥ 1 crore → "₹4.82 Cr"; ≥ 1 lakh → "₹18.4 L"; below a lakh → full form, no decimals.
 * Compact values show 3 significant digits (trailing zeros dropped) unless `decimals` is given.
 * Negatives get a leading minus: "-₹1,000.00".
 */
export function formatINR(paise: bigint, opts: FormatINROptions = {}): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const sign = negative ? '-' : '';

  if (opts.compact) {
    // ASSUMPTION: below one lakh, compact form shows whole rupees with grouping (no "K" unit).
    if (abs < PAISE_PER_LAKH) {
      const rupees = roundHalfUp(abs, 100n);
      return rupees === 0n ? '₹0' : `${sign}₹${groupIndian(rupees.toString())}`;
    }
    const pick = (unitPaise: bigint): { text: string; value: bigint; decimals: number } => {
      let decimals = opts.decimals;
      if (decimals === undefined) {
        // 3 significant digits: use 2 decimals while the rounded value is < 10, 1 while < 100.
        decimals = 0;
        for (const d of [2, 1]) {
          if (roundHalfUp(abs * 10n ** BigInt(d), unitPaise) < 1000n) {
            decimals = d;
            break;
          }
        }
      }
      const value = roundHalfUp(abs * 10n ** BigInt(decimals), unitPaise);
      let text = formatScaled(value, decimals);
      if (opts.decimals === undefined && text.includes('.')) text = text.replace(/\.?0+$/, '');
      return { text, value, decimals };
    };
    if (abs < PAISE_PER_CRORE) {
      const l = pick(PAISE_PER_LAKH);
      // 99.99 L may round to 100 L: show it as crore instead.
      if (l.value < 100n * 10n ** BigInt(l.decimals)) return `${sign}₹${l.text} L`;
    }
    return `${sign}₹${pick(PAISE_PER_CRORE).text} Cr`;
  }

  const decimals = opts.decimals ?? 2;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 2) {
    throw new RangeError('formatINR: decimals must be 0, 1 or 2 for the full form');
  }
  const value = roundHalfUp(abs, 10n ** BigInt(2 - decimals));
  return `${value === 0n ? '' : sign}₹${formatScaled(value, decimals)}`;
}

/**
 * Split `total` paise in proportion to `weights` using the largest-remainder
 * method. The parts always sum exactly to `total`. Ties in remainder go to the
 * earlier index. Weights must be non-negative with a positive sum.
 */
export function allocate(total: bigint, weights: number[]): bigint[] {
  if (weights.length === 0) throw new RangeError('allocate: no weights');
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    throw new RangeError('allocate: weights must be finite and non-negative');
  }
  // Scale weights to integers (6 decimals) so all arithmetic is exact.
  const w = weights.map((x) => BigInt(Math.round(x * 1_000_000)));
  const sum = w.reduce((a, b) => a + b, 0n);
  if (sum === 0n) throw new RangeError('allocate: weights sum to zero');
  const negative = total < 0n;
  const abs = negative ? -total : total;
  const parts = w.map((wi) => (abs * wi) / sum);
  const remainders = w.map((wi, i) => ({ i, r: (abs * wi) % sum }));
  let left = abs - parts.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (let k = 0; left > 0n; k++, left--) parts[remainders[k % remainders.length].i] += 1n;
  return negative ? parts.map((p) => -p) : parts;
}

/** Sum a list of bigints. */
export function sumPaise(values: bigint[]): bigint {
  return values.reduce((a, b) => a + b, 0n);
}
