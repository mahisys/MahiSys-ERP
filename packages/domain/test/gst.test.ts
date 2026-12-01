import { describe, expect, it } from 'vitest';
import { computeInvoiceTotals, splitGst } from '../src';

describe('splitGst', () => {
  it('splits intra-state into equal CGST and SGST', () => {
    const r = splitGst({ taxablePaise: 1000000n, ratePercent: 18, supplierStateCode: '27', placeOfSupplyStateCode: '27' });
    expect(r).toEqual({ cgst: 90000n, sgst: 90000n, igst: 0n, cess: 0n, total: 180000n, interState: false });
  });
  it('rounds each half on its own (half-up)', () => {
    // ₹123.45 at 5%: each half 2.5% = 308.625 → 309 paise; total 618 (IGST would be 617.25 → 617)
    const intra = splitGst({ taxablePaise: 12345n, ratePercent: 5, supplierStateCode: '27', placeOfSupplyStateCode: '27' });
    expect(intra.cgst).toBe(309n);
    expect(intra.sgst).toBe(309n);
    expect(intra.total).toBe(618n);
    const inter = splitGst({ taxablePaise: 12345n, ratePercent: 5, supplierStateCode: '27', placeOfSupplyStateCode: '29' });
    expect(inter.igst).toBe(617n);
    expect(inter.cgst).toBe(0n);
    expect(inter.interState).toBe(true);
  });
  it('handles fractional rates and cess', () => {
    const r = splitGst({ taxablePaise: 100000n, ratePercent: 0.25, supplierStateCode: '27', placeOfSupplyStateCode: '27', cessPercent: 1 });
    expect(r.cgst).toBe(125n);
    expect(r.cess).toBe(1000n);
    expect(r.total).toBe(1250n);
    expect(splitGst({ taxablePaise: 100000n, ratePercent: 0, supplierStateCode: '27', placeOfSupplyStateCode: '29' }).total).toBe(0n);
  });
  it('rejects negative rates', () => {
    expect(() => splitGst({ taxablePaise: 1n, ratePercent: -1, supplierStateCode: '27', placeOfSupplyStateCode: '27' })).toThrow();
  });
});

describe('computeInvoiceTotals', () => {
  const lines = [
    { qty: 3, ratePaise: 12345n, gstPercent: 18 },
    { qty: 2.5, ratePaise: 9999n, discountPaise: 500n, gstPercent: 12 },
  ];
  it('computes line taxes, totals and round-off (hand-worked)', () => {
    // Line 1: 3 × 123.45 = 370.35; 9% = 33.3315 → 33.33 each; total 437.01
    // Line 2: 2.5 × 99.99 = 249.975 → 249.98; less 5.00 = 244.98; 6% = 14.6988 → 14.70 each; total 274.38
    // Taxable 615.33 + tax 96.06 = 711.39 → rounded 711.00, round-off −0.39
    const t = computeInvoiceTotals(lines, { supplierStateCode: '27', placeOfSupplyStateCode: '27', roundOffToRupee: true });
    expect(t.lines[0]).toMatchObject({ grossPaise: 37035n, taxablePaise: 37035n, cgst: 3333n, sgst: 3333n, lineTotalPaise: 43701n });
    expect(t.lines[1]).toMatchObject({ grossPaise: 24998n, discountPaise: 500n, taxablePaise: 24498n, cgst: 1470n, sgst: 1470n, lineTotalPaise: 27438n });
    expect(t.taxablePaise).toBe(61533n);
    expect(t.cgst).toBe(4803n);
    expect(t.sgst).toBe(4803n);
    expect(t.igst).toBe(0n);
    expect(t.taxPaise).toBe(9606n);
    expect(t.totalBeforeRoundOffPaise).toBe(71139n);
    expect(t.roundOffPaise).toBe(-39n);
    expect(t.grandTotalPaise).toBe(71100n);
  });
  it('rounds up at 50 paise and supports inter-state', () => {
    const t = computeInvoiceTotals([{ qty: 1, ratePaise: 10000n, gstPercent: 0.5 }], {
      supplierStateCode: '27',
      placeOfSupplyStateCode: '29',
      roundOffToRupee: true,
    });
    expect(t.igst).toBe(50n);
    expect(t.totalBeforeRoundOffPaise).toBe(10050n);
    expect(t.roundOffPaise).toBe(50n);
    expect(t.grandTotalPaise).toBe(10100n);
  });
  it('leaves totals unrounded when round-off is off', () => {
    const t = computeInvoiceTotals(lines, { supplierStateCode: '27', placeOfSupplyStateCode: '29', roundOffToRupee: false });
    expect(t.igst).toBe(6666n + 2940n);
    expect(t.roundOffPaise).toBe(0n);
    expect(t.grandTotalPaise).toBe(71139n);
  });
  it('rejects a discount larger than the line', () => {
    expect(() =>
      computeInvoiceTotals([{ qty: 1, ratePaise: 100n, discountPaise: 101n, gstPercent: 18 }], {
        supplierStateCode: '27',
        placeOfSupplyStateCode: '27',
        roundOffToRupee: false,
      }),
    ).toThrow();
  });
});
