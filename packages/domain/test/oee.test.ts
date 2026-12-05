import { describe, expect, it } from 'vitest';
import { computeOee } from '../src';

describe('computeOee', () => {
  it('computes the standard example', () => {
    // 480 planned, 60 down → 420 run; ideal 1 min × 380 = 380 → perf 0.9048; good 361/380 = 0.95
    const r = computeOee({ plannedMinutes: 480, downtimeMinutes: 60, idealCycleMinutes: 1, totalCount: 380, goodCount: 361 });
    expect(r.availability).toBeCloseTo(0.875, 10);
    expect(r.performance).toBeCloseTo(380 / 420, 10);
    expect(r.quality).toBeCloseTo(0.95, 10);
    expect(r.oee).toBeCloseTo(0.875 * (380 / 420) * 0.95, 10);
    expect(r.oee).toBeCloseTo(0.7521, 4);
  });
  it('caps performance at 1', () => {
    const r = computeOee({ plannedMinutes: 100, downtimeMinutes: 0, idealCycleMinutes: 2, totalCount: 80, goodCount: 80 });
    expect(r.performance).toBe(1);
    expect(r.oee).toBe(1);
  });
  it('handles zero planned time or zero output', () => {
    expect(computeOee({ plannedMinutes: 0, downtimeMinutes: 0, idealCycleMinutes: 1, totalCount: 0, goodCount: 0 }).oee).toBe(0);
    const r = computeOee({ plannedMinutes: 480, downtimeMinutes: 480, idealCycleMinutes: 1, totalCount: 0, goodCount: 0 });
    expect(r).toMatchObject({ availability: 0, performance: 0, quality: 0, oee: 0 });
  });
  it('validates inputs', () => {
    expect(() => computeOee({ plannedMinutes: 10, downtimeMinutes: 11, idealCycleMinutes: 1, totalCount: 1, goodCount: 1 })).toThrow();
    expect(() => computeOee({ plannedMinutes: 10, downtimeMinutes: 1, idealCycleMinutes: 1, totalCount: 1, goodCount: 2 })).toThrow();
    expect(() => computeOee({ plannedMinutes: -1, downtimeMinutes: 0, idealCycleMinutes: 1, totalCount: 1, goodCount: 1 })).toThrow();
  });
});
