import { describe, expect, it } from 'vitest';
import {
  allocate,
  formatINR,
  groupIndian,
  mulQtyRate,
  paiseToDecimalString,
  paiseToRupees,
  pct,
  roundHalfUp,
  rupeesToPaise,
} from '../src';

describe('roundHalfUp', () => {
  it('rounds halves away from zero', () => {
    expect(roundHalfUp(5n, 2n)).toBe(3n);
    expect(roundHalfUp(-5n, 2n)).toBe(-3n);
    expect(roundHalfUp(7n, 3n)).toBe(2n); // 2.333
    expect(roundHalfUp(8n, 3n)).toBe(3n); // 2.667
    expect(roundHalfUp(-7n, 3n)).toBe(-2n);
    expect(roundHalfUp(5n, -2n)).toBe(-3n);
    expect(roundHalfUp(0n, 7n)).toBe(0n);
  });
  it('throws on zero denominator', () => {
    expect(() => roundHalfUp(1n, 0n)).toThrow();
  });
});

describe('pct', () => {
  it('computes percentages in bigint with half-up', () => {
    expect(pct(10000n, 18)).toBe(1800n);
    expect(pct(12345n, 9)).toBe(1111n); // 1111.05
    expect(pct(150n, 9)).toBe(14n); // 13.5 → 14
    expect(pct(12345n, 2.5)).toBe(309n); // 308.625
    expect(pct(1000000n, 0.1125)).toBe(1125n);
    expect(pct(-150n, 9)).toBe(-14n);
    expect(pct(333n, 0)).toBe(0n);
  });
  it('rejects more than 4 decimals', () => {
    expect(() => pct(100n, 0.123456)).toThrow();
  });
});

describe('rupees <-> paise', () => {
  it('parses numbers and strings', () => {
    expect(rupeesToPaise(1234.5)).toBe(123450n);
    expect(rupeesToPaise('12,34,567.89')).toBe(123456789n);
    expect(rupeesToPaise('₹ 1,000')).toBe(100000n);
    expect(rupeesToPaise('-10.05')).toBe(-1005n);
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30n);
    expect(rupeesToPaise('2.675')).toBe(268n); // half-up on the third decimal
    expect(rupeesToPaise('.5')).toBe(50n);
    expect(rupeesToPaise(1e15)).toBe(100000000000000000n);
  });
  it('rejects garbage', () => {
    expect(() => rupeesToPaise('abc')).toThrow();
    expect(() => rupeesToPaise('')).toThrow();
    expect(() => rupeesToPaise(NaN)).toThrow();
  });
  it('converts back', () => {
    expect(paiseToRupees(123450n)).toBe(1234.5);
    expect(paiseToDecimalString(123450n)).toBe('1234.50');
    expect(paiseToDecimalString(-5n)).toBe('-0.05');
    expect(paiseToDecimalString(0n)).toBe('0.00');
  });
  it('multiplies quantity by rate with half-up', () => {
    expect(mulQtyRate(2.5, 333n)).toBe(833n); // 832.5 → 833
    expect(mulQtyRate(0.3333, 100n)).toBe(33n);
    expect(mulQtyRate(1000, 7250n)).toBe(7250000n);
  });
});

describe('formatINR', () => {
  it('uses Indian grouping', () => {
    expect(groupIndian('1234567')).toBe('12,34,567');
    expect(groupIndian('123')).toBe('123');
    expect(groupIndian('1234')).toBe('1,234');
    expect(groupIndian('123456789')).toBe('12,34,56,789');
    expect(formatINR(123456789n)).toBe('₹12,34,567.89');
    expect(formatINR(0n)).toBe('₹0.00');
    expect(formatINR(5n)).toBe('₹0.05');
    expect(formatINR(10000000000n)).toBe('₹10,00,00,000.00');
  });
  it('formats negatives with a leading minus', () => {
    expect(formatINR(-123456789n)).toBe('-₹12,34,567.89');
    expect(formatINR(-1840000000n, { compact: true })).toBe('-₹1.84 Cr');
  });
  it('supports fewer decimals', () => {
    expect(formatINR(123456789n, { decimals: 0 })).toBe('₹12,34,568');
    expect(formatINR(123456749n, { decimals: 1 })).toBe('₹12,34,567.5');
    expect(() => formatINR(1n, { decimals: 3 })).toThrow();
  });
  it('formats compact lakh/crore', () => {
    expect(formatINR(4820000000n, { compact: true })).toBe('₹4.82 Cr'); // ₹4,82,00,000
    expect(formatINR(184000000n, { compact: true })).toBe('₹18.4 L');
    expect(formatINR(15700000n, { compact: true })).toBe('₹1.57 L');
    expect(formatINR(15740000n, { compact: true })).toBe('₹1.57 L');
    expect(formatINR(15750000n, { compact: true })).toBe('₹1.58 L');
    expect(formatINR(10000000n, { compact: true })).toBe('₹1 L');
    expect(formatINR(999950000n, { compact: true })).toBe('₹1 Cr'); // 99.995 L rounds to 100 L
    expect(formatINR(123456700000n, { compact: true })).toBe('₹123 Cr');
    expect(formatINR(12345670000000n, { compact: true })).toBe('₹12,346 Cr');
    expect(formatINR(4500000n, { compact: true })).toBe('₹45,000');
    expect(formatINR(4820000000n, { compact: true, decimals: 1 })).toBe('₹4.8 Cr');
    expect(formatINR(0n, { compact: true })).toBe('₹0');
  });
});

describe('allocate', () => {
  it('sums exactly with largest remainder', () => {
    const parts = allocate(100n, [1, 1, 1]);
    expect(parts).toEqual([34n, 33n, 33n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(100n);
  });
  it('gives remainder to the largest fractional parts', () => {
    // 1000 × [0.15, 0.35, 0.5] / 1 = 150, 350, 500 exact
    expect(allocate(1000n, [15, 35, 50])).toEqual([150n, 350n, 500n]);
    // 10 × [2,3,5]/10... 7 paise over [1,2,4]: 1, 2, 4
    expect(allocate(7n, [1, 2, 4])).toEqual([1n, 2n, 4n]);
    // 10 over [1,1,1,1,1,1]: 1.666 each → 2,2,2,2,1,1
    expect(allocate(10n, [1, 1, 1, 1, 1, 1])).toEqual([2n, 2n, 2n, 2n, 1n, 1n]);
    // 100 over [0.3, 0.7, 2]: 10, 23.33, 66.67 → 10, 23, 67
    expect(allocate(100n, [0.3, 0.7, 2])).toEqual([10n, 23n, 67n]);
  });
  it('handles negatives and zero weights', () => {
    expect(allocate(-100n, [1, 1, 1])).toEqual([-34n, -33n, -33n]);
    expect(allocate(50n, [0, 1])).toEqual([0n, 50n]);
  });
  it('rejects bad weights', () => {
    expect(() => allocate(10n, [])).toThrow();
    expect(() => allocate(10n, [0, 0])).toThrow();
    expect(() => allocate(10n, [-1, 2])).toThrow();
  });
});
