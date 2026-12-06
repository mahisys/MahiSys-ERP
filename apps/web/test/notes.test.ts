import { describe, expect, it } from 'vitest';
import { parseQty, parseRate, previewNote } from '@/lib/notes';

describe('credit/debit note preview', () => {
  it('intra-state: CGST + SGST, rounded to the rupee for credit notes', () => {
    // 2 × ₹450.00 at 18% → taxable 900.00, CGST 81.00, SGST 81.00 → 1062.00
    const p = previewNote([{ qty: 2, ratePaise: 45000n, gstPercent: 18 }], { interState: false, roundToRupee: true });
    expect(p.taxablePaise).toBe(90000n);
    expect(p.cgstPaise).toBe(8100n);
    expect(p.sgstPaise).toBe(8100n);
    expect(p.igstPaise).toBe(0n);
    expect(p.totalPaise).toBe(106200n);
  });
  it('inter-state: IGST; unused lines contribute nothing', () => {
    const p = previewNote([{ qty: 0, ratePaise: 100n, gstPercent: 18 }, { qty: 3, ratePaise: 33333n, gstPercent: 12 }], { interState: true, roundToRupee: false });
    expect(p.lines[0].taxablePaise).toBe(0n);
    expect(p.taxablePaise).toBe(99999n);
    expect(p.igstPaise).toBe(12000n);
    expect(p.cgstPaise).toBe(0n);
    expect(p.roundOffPaise).toBe(0n);
  });
  it('rounds the credit-note total to the nearest rupee', () => {
    const p = previewNote([{ qty: 1, ratePaise: 10050n, gstPercent: 5 }], { interState: false, roundToRupee: true });
    expect(p.totalPaise % 100n).toBe(0n);
    expect(p.totalPaise - (p.taxablePaise + p.cgstPaise + p.sgstPaise)).toBe(p.roundOffPaise);
  });
  it('parses user input safely', () => {
    expect(parseQty('2.5')).toBe(2.5);
    expect(parseQty('-3')).toBe(0);
    expect(parseQty('abc')).toBe(0);
    expect(parseRate('1,250.50')).toBe(125050n);
    expect(parseRate('')).toBeNull();
    expect(parseRate('0')).toBeNull();
  });
});
