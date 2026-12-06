import { describe, expect, it } from 'vitest';
import { fromQtyUnits, roundQty, toQtyUnits } from '../src';

describe('roundQty', () => {
  it('rounds to 4 dp half away from zero', () => {
    expect(roundQty(1.00005)).toBe(1.0001);
    expect(roundQty(1.00004)).toBe(1);
    expect(roundQty(-1.00005)).toBe(-1.0001);
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
    expect(roundQty(2.23456789)).toBe(2.2346);
    expect(roundQty(1e-7)).toBe(0);
    expect(roundQty(0)).toBe(0);
  });
  it('rejects non-finite', () => {
    expect(() => roundQty(Infinity)).toThrow();
  });
  it('converts to and from quantity units', () => {
    expect(toQtyUnits(1.2345)).toBe(12345n);
    expect(toQtyUnits(0.884)).toBe(8840n);
    expect(fromQtyUnits(12345n)).toBe(1.2345);
  });
});
