import { describe, expect, it } from 'vitest';
import { aqlSampleSize, evaluateInspection, evaluateReading, repeatDefect, type AqlRow } from '../src';

const spec = { nominal: 25, lowerTol: -0.05, upperTol: 0.1 };

describe('evaluateReading', () => {
  it('passes inside and on the limits, fails outside', () => {
    expect(evaluateReading(25.02, spec).result).toBe('pass');
    expect(evaluateReading(24.95, spec).result).toBe('pass');
    expect(evaluateReading(25.1, spec).result).toBe('pass');
    expect(evaluateReading(24.949, spec).result).toBe('fail');
    expect(evaluateReading(25.11, spec)).toMatchObject({ result: 'fail', lowerLimit: 24.95, upperLimit: 25.1 });
  });
  it('treats tolerance sign as irrelevant', () => {
    expect(evaluateReading(24.96, { nominal: 25, lowerTol: 0.05, upperTol: 0.05 }).result).toBe('pass');
  });
});

describe('evaluateInspection', () => {
  it('fails if any characteristic fails', () => {
    expect(
      evaluateInspection([
        { characteristic: 'OD', value: 25.02, spec },
        { characteristic: 'Visual', ok: true },
      ]),
    ).toEqual({ result: 'pass', failed: [] });
    expect(
      evaluateInspection([
        { characteristic: 'OD', value: 26, spec },
        { characteristic: 'Visual', ok: false },
      ]),
    ).toEqual({ result: 'fail', failed: ['OD', 'Visual'] });
    expect(evaluateInspection([]).result).toBe('fail');
  });
});

describe('repeatDefect', () => {
  const history = [
    { item: 'BRK-01', characteristic: 'OD', date: '2026-11-01' }, // outside 30-day window
    { item: 'BRK-01', characteristic: 'OD', date: '2026-11-02' },
    { item: 'BRK-01', characteristic: 'OD', date: '2026-11-20' },
    { item: 'BRK-01', characteristic: 'ID', date: '2026-11-21' },
    { item: 'BRK-02', characteristic: 'OD', date: '2026-11-22' },
    { item: 'BRK-01', characteristic: 'OD', date: '2026-12-01' },
  ];
  it('counts the same item and characteristic within the window', () => {
    expect(repeatDefect(history, { item: 'BRK-01', characteristic: 'OD' }, 3, 30, '2026-12-01')).toEqual({ count: 3, repeat: true });
    expect(repeatDefect(history, { item: 'BRK-01', characteristic: 'OD' }, 4, 30, '2026-12-01').repeat).toBe(false);
    expect(repeatDefect(history, { item: 'BRK-01', characteristic: 'OD' }, 3, 7, '2026-12-01').count).toBe(1);
  });
});

describe('aqlSampleSize', () => {
  // Table is data from settings (illustrative rows, not a standard).
  const table: AqlRow[] = [
    { minLot: 2, maxLot: 8, sampleSize: 2, acceptNumber: 0, rejectNumber: 1 },
    { minLot: 9, maxLot: 15, sampleSize: 3, acceptNumber: 0, rejectNumber: 1 },
    { minLot: 281, maxLot: 500, sampleSize: 50, acceptNumber: 1, rejectNumber: 2 },
  ];
  it('looks up the row for the lot size', () => {
    expect(aqlSampleSize(300, table)).toMatchObject({ sampleSize: 50, acceptNumber: 1, inspectAll: false });
    expect(aqlSampleSize(9, table).sampleSize).toBe(3);
  });
  it('inspects the whole lot when the sample is not smaller', () => {
    expect(aqlSampleSize(2, table)).toMatchObject({ sampleSize: 2, inspectAll: true });
  });
  it('throws when no row covers the lot', () => {
    expect(() => aqlSampleSize(100, table)).toThrow();
    expect(() => aqlSampleSize(0, table)).toThrow();
  });
});
