import { describe, expect, it } from 'vitest';
import { canPlace, capacityLoad, findOverlaps, istDateTime, promisedDate, type Slot } from '../src';

const t = (h: number, m = 0) => istDateTime('2026-12-01', h, m);
const slots: Slot[] = [
  { id: 'J1', machine: 'CNC-1', start: t(8), end: t(10) },
  { id: 'J2', machine: 'CNC-1', start: t(10), end: t(12) }, // touches J1: no clash
  { id: 'J3', machine: 'CNC-1', start: t(11), end: t(13) }, // overlaps J2 by 60 min
  { id: 'J4', machine: 'VMC-2', start: t(8), end: t(16) },
];

describe('findOverlaps', () => {
  it('finds double-booked machines only', () => {
    expect(findOverlaps(slots)).toEqual([{ machine: 'CNC-1', a: 'J2', b: 'J3', minutes: 60 }]);
  });
  it('finds contained slots', () => {
    const r = findOverlaps([
      { id: 'A', machine: 'M', start: t(8), end: t(16) },
      { id: 'B', machine: 'M', start: t(9), end: t(10) },
      { id: 'C', machine: 'M', start: t(15), end: t(17) },
    ]);
    expect(r.map((o) => [o.a, o.b, o.minutes])).toEqual([
      ['A', 'B', 60],
      ['A', 'C', 60],
    ]);
  });
  it('rejects inverted slots', () => {
    expect(() => findOverlaps([{ id: 'X', machine: 'M', start: t(10), end: t(9) }])).toThrow();
  });
});

describe('canPlace', () => {
  it('prevents double-booking and allows moves of the same job', () => {
    expect(canPlace(slots, { id: 'N', machine: 'CNC-1', start: t(13), end: t(14) })).toEqual({ ok: true, clashes: [] });
    expect(canPlace(slots, { id: 'N', machine: 'CNC-1', start: t(9), end: t(11) })).toEqual({ ok: false, clashes: ['J1', 'J2'] });
    expect(canPlace(slots, { id: 'J1', machine: 'CNC-1', start: t(7), end: t(9) }).ok).toBe(true);
    expect(canPlace(slots, { id: 'N', machine: 'VMC-3', start: t(9), end: t(11) }).ok).toBe(true);
  });
});

describe('promisedDate', () => {
  it('adds buffer days to the IST date of the last operation end', () => {
    expect(promisedDate(istDateTime('2026-12-18', 23, 30), 2)).toBe('2026-12-20');
    expect(promisedDate(istDateTime('2026-12-19', 0, 30), 2)).toBe('2026-12-21');
  });
});

describe('capacityLoad', () => {
  it('sums setup + cycle × qty per work centre and day', () => {
    const rows = capacityLoad(
      [
        { workCentre: 'CNC', setupMinutes: 45, cycleMinutes: 2.5, qty: 100, date: '2026-12-02' },
        { workCentre: 'CNC', setupMinutes: 30, cycleMinutes: 1, qty: 200, date: '2026-12-02' },
        { workCentre: 'CNC', setupMinutes: 0, cycleMinutes: 1, qty: 60, date: '2026-12-01' },
        { workCentre: 'PRESS', setupMinutes: 10, cycleMinutes: 0.2, qty: 100, date: '2026-12-01' },
      ],
      { CNC: 480 },
    );
    expect(rows).toEqual([
      { workCentre: 'CNC', date: '2026-12-01', loadMinutes: 60, availableMinutes: 480, loadPercent: 12.5, overloaded: false },
      { workCentre: 'CNC', date: '2026-12-02', loadMinutes: 525, availableMinutes: 480, loadPercent: 109.4, overloaded: true },
      { workCentre: 'PRESS', date: '2026-12-01', loadMinutes: 30, availableMinutes: 0, loadPercent: Infinity, overloaded: true },
    ]);
  });
});
