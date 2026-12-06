import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JOBWORK_CAPITAL_GOODS_YEARS,
  DEFAULT_JOBWORK_INPUTS_YEARS,
  canCloseChallan,
  challanBalance,
  statutoryReturnDeadline,
} from '../src';

describe('challanBalance', () => {
  it('computes unexplained quantity', () => {
    expect(challanBalance({ sentQty: 1000, receivedProcessedQty: 950.5, processLossQty: 12.25, scrapReturnedQty: 30 })).toEqual({
      unexplainedQty: 7.25,
      accountedQty: 992.75,
    });
    expect(challanBalance({ sentQty: 0.3, receivedProcessedQty: 0.1, processLossQty: 0.2, scrapReturnedQty: 0 }).unexplainedQty).toBe(0);
  });
  it('rejects negatives', () => {
    expect(() => challanBalance({ sentQty: 1, receivedProcessedQty: -1, processLossQty: 0, scrapReturnedQty: 0 })).toThrow();
  });
});

describe('canCloseChallan', () => {
  it('blocks closing with unexplained quantity', () => {
    const r = canCloseChallan({ sentQty: 100, receivedProcessedQty: 90, processLossQty: 2, scrapReturnedQty: 3 });
    expect(r.allowed).toBe(false);
    expect(r.reason).toMatch(/^5 still unexplained/);
    expect(canCloseChallan({ sentQty: 100, receivedProcessedQty: 95, processLossQty: 2, scrapReturnedQty: 3 })).toEqual({ allowed: true });
    expect(canCloseChallan({ sentQty: 100, receivedProcessedQty: 99, processLossQty: 2, scrapReturnedQty: 0 }).reason).toMatch(/more accounted/);
  });
  it('honours a tolerance', () => {
    expect(canCloseChallan({ sentQty: 100, receivedProcessedQty: 99.9, processLossQty: 0, scrapReturnedQty: 0 }, 0.1).allowed).toBe(true);
  });
});

describe('statutoryReturnDeadline', () => {
  const limits = { inputsYears: DEFAULT_JOBWORK_INPUTS_YEARS, capitalGoodsYears: DEFAULT_JOBWORK_CAPITAL_GOODS_YEARS };
  it('adds the limit for the kind of goods', () => {
    expect(statutoryReturnDeadline('2026-12-01', 'inputs', limits)).toBe('2027-12-01');
    expect(statutoryReturnDeadline('2026-12-01', 'capital_goods', limits)).toBe('2029-12-01');
    expect(statutoryReturnDeadline('2028-02-29', 'inputs', limits)).toBe('2029-02-28');
  });
});
