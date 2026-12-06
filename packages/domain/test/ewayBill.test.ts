import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EWAY_KM_PER_DAY,
  DEFAULT_EWAY_ODC_KM_PER_DAY,
  DEFAULT_EWAY_THRESHOLD_PAISE,
  ewayBillRequired,
  ewayBillValidity,
  istDateTime,
} from '../src';

const gen = istDateTime('2026-12-01', 10, 0);

describe('ewayBillValidity', () => {
  it('gives one day up to the km-per-day limit, expiring at midnight of the following day', () => {
    const v = ewayBillValidity({ distanceKm: 150, generatedAt: gen, kmPerDay: DEFAULT_EWAY_KM_PER_DAY });
    expect(v.days).toBe(1);
    expect(v.lastValidDate).toBe('2026-12-02');
    expect(v.validUntil.toISOString()).toBe('2026-12-02T18:29:59.999Z'); // 23:59:59.999 IST
  });
  it('adds a day for every further block or part of a block', () => {
    expect(ewayBillValidity({ distanceKm: 200, generatedAt: gen }).days).toBe(1);
    expect(ewayBillValidity({ distanceKm: 201, generatedAt: gen }).days).toBe(2);
    const v = ewayBillValidity({ distanceKm: 450, generatedAt: gen });
    expect(v.days).toBe(3);
    expect(v.lastValidDate).toBe('2026-12-04');
  });
  it('uses the IST date of generation', () => {
    // 23:50 IST on 1 Dec is 18:20 UTC on 1 Dec; 00:10 IST on 2 Dec is 18:40 UTC on 1 Dec
    expect(ewayBillValidity({ distanceKm: 10, generatedAt: istDateTime('2026-12-01', 23, 50) }).lastValidDate).toBe('2026-12-02');
    expect(ewayBillValidity({ distanceKm: 10, generatedAt: istDateTime('2026-12-02', 0, 10) }).lastValidDate).toBe('2026-12-03');
  });
  it('uses the over-dimensional rate when given', () => {
    const v = ewayBillValidity({ distanceKm: 30, generatedAt: gen, overDimensional: { kmPerDay: DEFAULT_EWAY_ODC_KM_PER_DAY } });
    expect(v.days).toBe(2);
  });
  it('validates distance', () => {
    expect(() => ewayBillValidity({ distanceKm: 0, generatedAt: gen })).toThrow();
  });
});

describe('ewayBillRequired', () => {
  it('requires a bill only above the threshold', () => {
    expect(ewayBillRequired(5_000_000n, DEFAULT_EWAY_THRESHOLD_PAISE)).toBe(false);
    expect(ewayBillRequired(5_000_001n, DEFAULT_EWAY_THRESHOLD_PAISE)).toBe(true);
    expect(ewayBillRequired(1_000n, 0n)).toBe(true);
  });
});
