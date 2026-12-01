import { describe, expect, it } from 'vitest';
import {
  EMPTY_WAC,
  NegativeStockError,
  applyIssue,
  applyReceipt,
  assertNonNegative,
  fifoIssue,
  fifoQty,
  fifoReceipt,
  fifoValue,
  wacRate,
} from '../src';

describe('weighted average', () => {
  it('averages receipts and values issues half-up', () => {
    // 100 @ ₹10.00 + 50 @ ₹11.00 = 150 for ₹1,550.00 (avg ₹10.3333)
    let s = applyReceipt(EMPTY_WAC, 100, 100000n);
    s = applyReceipt(s, 50, 55000n);
    expect(s).toEqual({ qty: 150, valuePaise: 155000n });
    expect(wacRate(s)).toBe(1033n);
    // Issue 40: 40 × 155000 / 150 = 41333.33 → 41333
    const i1 = applyIssue(s, 40);
    expect(i1.issueValuePaise).toBe(41333n);
    expect(i1.state).toEqual({ qty: 110, valuePaise: 113667n });
    // Issue 55: 55 × 113667 / 110 = 56833.5 → 56834 (half-up)
    const i2 = applyIssue(i1.state, 55);
    expect(i2.issueValuePaise).toBe(56834n);
    // Last issue empties stock and takes the exact remainder
    const i3 = applyIssue(i2.state, 55);
    expect(i3.issueValuePaise).toBe(113667n - 56834n);
    expect(i3.state).toEqual({ qty: 0, valuePaise: 0n });
    expect(i1.issueValuePaise + i2.issueValuePaise + i3.issueValuePaise).toBe(155000n);
  });

  it('handles fractional quantities', () => {
    const s = applyReceipt(EMPTY_WAC, 3, 1000n);
    const i = applyIssue(s, 1.5);
    expect(i.issueValuePaise).toBe(500n);
    expect(applyIssue(s, 1).issueValuePaise).toBe(333n);
    expect(applyIssue(i.state, 1.5).state.valuePaise).toBe(0n);
  });

  it('refuses to go negative', () => {
    const s = applyReceipt(EMPTY_WAC, 10, 1000n);
    expect(() => applyIssue(s, 10.0001)).toThrow(NegativeStockError);
    expect(() => applyIssue(s, 0)).toThrow();
    expect(() => applyReceipt(s, -1, 0n)).toThrow();
  });
});

describe('FIFO', () => {
  it('issues from oldest layers first', () => {
    let layers = fifoReceipt([], 100, 100000n, 'GRN-1'); // ₹10.00
    layers = fifoReceipt(layers, 50, 60000n, 'GRN-2'); // ₹12.00
    expect(fifoQty(layers)).toBe(150);
    expect(fifoValue(layers)).toBe(160000n);
    const r = fifoIssue(layers, 120);
    expect(r.issueValuePaise).toBe(100000n + 24000n);
    expect(r.consumed).toEqual([
      { ref: 'GRN-1', qty: 100, valuePaise: 100000n },
      { ref: 'GRN-2', qty: 20, valuePaise: 24000n },
    ]);
    expect(r.layers).toEqual([{ qty: 30, valuePaise: 36000n, ref: 'GRN-2' }]);
  });

  it('rounds partial layers half-up and the last unit takes the remainder', () => {
    const layers = fifoReceipt([], 3, 1000n);
    const a = fifoIssue(layers, 1); // 333.33 → 333
    expect(a.issueValuePaise).toBe(333n);
    const b = fifoIssue(a.layers, 1); // 1 × 667 / 2 = 333.5 → 334
    expect(b.issueValuePaise).toBe(334n);
    const c = fifoIssue(b.layers, 1);
    expect(c.issueValuePaise).toBe(333n);
    expect(c.layers).toEqual([]);
  });

  it('refuses to issue more than on hand', () => {
    expect(() => fifoIssue(fifoReceipt([], 5, 500n), 6)).toThrow(NegativeStockError);
  });
});

describe('assertNonNegative', () => {
  it('throws on negatives only', () => {
    expect(() => assertNonNegative(0)).not.toThrow();
    expect(() => assertNonNegative(-0.00001)).not.toThrow(); // rounds to 0 at 4 dp
    expect(() => assertNonNegative(-0.0001)).toThrow(NegativeStockError);
    expect(() => assertNonNegative(-1n, 'value')).toThrow(/value/);
  });
});
