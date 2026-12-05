import { describe, expect, it } from 'vitest';
import { computeTds, rupeesToPaise as r } from '../src';

// Illustrative settings rows (not statutory truth): 194C-like 1%, single ₹30,000, aggregate ₹1,00,000.
const base = {
  sectionRatePercent: 1,
  thresholdSinglePaise: r(30000),
  thresholdAggregatePaise: r(100000),
  aggregateSoFarPaise: 0n,
  panAvailable: true,
  noPanRatePercent: 20,
};

describe('computeTds', () => {
  it('does not apply below both thresholds', () => {
    expect(computeTds({ ...base, amountPaise: r(25000) })).toMatchObject({ applicable: false, tdsPaise: 0n });
  });
  it('applies when a single payment exceeds its threshold', () => {
    const t = computeTds({ ...base, amountPaise: r(40000) });
    expect(t).toMatchObject({ applicable: true, tdsPaise: r(400), reason: 'Single payment above threshold' });
  });
  it('applies when the aggregate is crossed, optionally catching up', () => {
    const args = { ...base, amountPaise: r(25000), aggregateSoFarPaise: r(80000) };
    expect(computeTds(args)).toMatchObject({ applicable: true, basePaise: r(25000), tdsPaise: r(250) });
    expect(computeTds({ ...args, catchUpOnAggregate: true })).toMatchObject({ basePaise: r(105000), tdsPaise: r(1050) });
    // Already above threshold earlier: no catch-up again
    expect(computeTds({ ...args, aggregateSoFarPaise: r(120000), catchUpOnAggregate: true }).basePaise).toBe(r(25000));
  });
  it('uses the no-PAN rate when PAN is missing', () => {
    const t = computeTds({ ...base, amountPaise: r(40000), panAvailable: false });
    expect(t.ratePercent).toBe(20);
    expect(t.tdsPaise).toBe(r(8000));
    expect(t.reason).toMatch(/PAN not available/);
  });
  it('applies always when the section has no threshold, with half-up paise and optional rupee rounding', () => {
    const t = computeTds({ ...base, thresholdSinglePaise: undefined, thresholdAggregatePaise: undefined, sectionRatePercent: 2, amountPaise: 12345n });
    expect(t).toMatchObject({ applicable: true, tdsPaise: 247n }); // 246.9 → 247
    const rr = computeTds({ ...base, thresholdSinglePaise: undefined, thresholdAggregatePaise: undefined, sectionRatePercent: 10, amountPaise: r(1234.5), roundToRupee: true });
    expect(rr.tdsPaise).toBe(r(123)); // 123.45 → 123
  });
  it('rejects negative amounts', () => {
    expect(() => computeTds({ ...base, amountPaise: -1n })).toThrow();
  });
});
