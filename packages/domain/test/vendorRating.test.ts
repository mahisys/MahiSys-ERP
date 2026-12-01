import { describe, expect, it } from 'vitest';
import { computeVendorRating } from '../src';

describe('computeVendorRating', () => {
  const deliveries = [
    { promised: '2026-11-10', received: '2026-11-09' },
    { promised: '2026-11-15', received: '2026-11-15' },
    { promised: '2026-11-20', received: '2026-11-22' },
    { promised: '2026-11-25', received: '2026-11-25' },
  ];
  it('weights on-time delivery and quality', () => {
    // On time 3/4 = 75%; PPM 50/10000 = 5000; quality 99.5%; score 0.6×75 + 0.4×99.5 = 84.8
    expect(computeVendorRating({ deliveries, receivedQty: 10000, rejectedQty: 50, weights: { delivery: 60, quality: 40 } })).toEqual({
      onTimePercent: 75,
      ppm: 5000,
      qualityPercent: 99.5,
      score: 84.8,
    });
  });
  it('drops after a late GRN and a rejection', () => {
    const before = computeVendorRating({ deliveries, receivedQty: 10000, rejectedQty: 50, weights: { delivery: 60, quality: 40 } });
    const after = computeVendorRating({
      deliveries: [...deliveries, { promised: '2026-11-30', received: '2026-12-03' }],
      receivedQty: 10500,
      rejectedQty: 150,
      weights: { delivery: 60, quality: 40 },
    });
    expect(after.score).toBeLessThan(before.score);
    expect(after.onTimePercent).toBe(60);
  });
  it('honours grace days and empty data', () => {
    expect(computeVendorRating({ deliveries, receivedQty: 1, rejectedQty: 0, weights: { delivery: 1, quality: 1 }, graceDays: 2 }).onTimePercent).toBe(100);
    expect(computeVendorRating({ deliveries: [], receivedQty: 0, rejectedQty: 0, weights: { delivery: 1, quality: 1 } }).score).toBe(100);
  });
  it('validates input', () => {
    expect(() => computeVendorRating({ deliveries, receivedQty: 1, rejectedQty: 2, weights: { delivery: 1, quality: 1 } })).toThrow();
    expect(() => computeVendorRating({ deliveries, receivedQty: 1, rejectedQty: 0, weights: { delivery: 0, quality: 0 } })).toThrow();
  });
});
