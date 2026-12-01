import { describe, expect, it } from 'vitest';
import {
  addWorkingMinutes,
  computeDueAt,
  computeReminderTimes,
  istDateTime,
  isWithinShift,
  nextShiftStart,
  workingMinutesBetween,
  type WorkingCalendar,
} from '../src';

const at = (date: string, h: number, m = 0) => istDateTime(date, h, m);
const iso = (d: Date) => d.toISOString();

// Two contiguous shifts 06:00–14:00 and 14:00–22:00, Monday–Saturday, Christmas holiday.
// 2026-12-01 is a Tuesday; 2026-12-25 is a Friday.
const twoShift: WorkingCalendar = {
  shifts: [
    { start: '06:00', end: '14:00' },
    { start: '14:00', end: '22:00' },
  ],
  workingWeekdays: [1, 2, 3, 4, 5, 6],
  holidays: ['2026-12-25'],
};

// Day 08:00–20:00 and night 20:00–08:00 (crosses midnight), Monday–Friday.
const roundClock: WorkingCalendar = {
  shifts: [
    { start: '08:00', end: '20:00' },
    { start: '20:00', end: '08:00' },
  ],
  workingWeekdays: [1, 2, 3, 4, 5],
  holidays: [],
};

describe('addWorkingMinutes', () => {
  it('carries over the night to the next shift', () => {
    expect(iso(addWorkingMinutes(at('2026-12-01', 21), 120, twoShift))).toBe(iso(at('2026-12-02', 7)));
  });
  it('starts counting at the next shift when outside hours', () => {
    expect(iso(addWorkingMinutes(at('2026-12-01', 3), 30, twoShift))).toBe(iso(at('2026-12-01', 6, 30)));
  });
  it('ends exactly at shift end rather than the next start', () => {
    expect(iso(addWorkingMinutes(at('2026-12-01', 20), 120, twoShift))).toBe(iso(at('2026-12-01', 22)));
  });
  it('skips the weekly off', () => {
    // Saturday 21:30 + 60 → 30 min Saturday, Sunday off, Monday 06:30
    expect(iso(addWorkingMinutes(at('2026-12-05', 21, 30), 60, twoShift))).toBe(iso(at('2026-12-07', 6, 30)));
  });
  it('skips holidays', () => {
    // Thursday 24 Dec 21:00 + 120 → 60 Thursday, Friday holiday, Saturday 07:00
    expect(iso(addWorkingMinutes(at('2026-12-24', 21), 120, twoShift))).toBe(iso(at('2026-12-26', 7)));
  });
  it('handles 24 working hours (SLA "quote in 24 working hours")', () => {
    // Monday 09:00: 780 min Monday (to 22:00), 660 min Tuesday from 06:00 → 17:00
    expect(iso(addWorkingMinutes(at('2026-11-30', 9), 24 * 60, twoShift))).toBe(iso(at('2026-12-01', 17)));
  });
  it('handles shifts crossing midnight', () => {
    // Friday night shift runs to Saturday 08:00; then nothing until Monday 08:00.
    expect(iso(addWorkingMinutes(at('2026-12-05', 7), 120, roundClock))).toBe(iso(at('2026-12-07', 9)));
    // Tuesday 19:00 + 3h → crosses 20:00 shift change and midnight seamlessly
    expect(iso(addWorkingMinutes(at('2026-12-01', 23), 120, roundClock))).toBe(iso(at('2026-12-02', 1)));
  });
  it('spans many weeks', () => {
    // 10 working days of 16 h from Monday 30 Nov 06:00: Mon–Sat (6) + Mon–Thu (4) → Thursday 10 Dec 22:00
    expect(iso(addWorkingMinutes(at('2026-11-30', 6), 10 * 16 * 60, twoShift))).toBe(iso(at('2026-12-10', 22)));
    // Across a chunk boundary (> 31 days)
    expect(workingMinutesBetween(at('2026-12-01', 0), at('2027-02-01', 0), twoShift)).toBe(52 * 960); // 52 working days (Sundays and 25 Dec off)
  });
  it('returns the start for zero minutes and rejects negatives', () => {
    expect(iso(addWorkingMinutes(at('2026-12-06', 3), 0, twoShift))).toBe(iso(at('2026-12-06', 3)));
    expect(() => addWorkingMinutes(at('2026-12-06', 3), -1, twoShift)).toThrow();
  });
  it('rejects an empty calendar', () => {
    expect(() => addWorkingMinutes(at('2026-12-01', 3), 1, { ...twoShift, shifts: [] })).toThrow();
  });
});

describe('workingMinutesBetween', () => {
  it('sums working time across a weekend', () => {
    // Fri 12:00–22:00 = 600, Sat 06–22 = 960, Sun 0, Mon 06–10 = 240
    expect(workingMinutesBetween(at('2026-12-04', 12), at('2026-12-07', 10), twoShift)).toBe(1800);
  });
  it('is negative when reversed and zero outside shifts', () => {
    expect(workingMinutesBetween(at('2026-12-07', 10), at('2026-12-04', 12), twoShift)).toBe(-1800);
    expect(workingMinutesBetween(at('2026-12-06', 1), at('2026-12-06', 23), twoShift)).toBe(0);
  });
  it('counts a midnight-crossing night shift', () => {
    const night: WorkingCalendar = { shifts: [{ start: '22:00', end: '06:00' }], workingWeekdays: [1, 2, 3, 4, 5], holidays: [] };
    expect(workingMinutesBetween(at('2026-12-01', 20), at('2026-12-02', 8), night)).toBe(480);
    // Monday 00:00–06:00 belongs to Sunday's (non-working) shift
    expect(workingMinutesBetween(at('2026-12-07', 0), at('2026-12-07', 6), night)).toBe(0);
    // Saturday 00:00–06:00 belongs to Friday's shift
    expect(workingMinutesBetween(at('2026-12-05', 0), at('2026-12-05', 6), night)).toBe(360);
  });
  it('round-trips with addWorkingMinutes', () => {
    const start = at('2026-12-03', 13, 17);
    const end = addWorkingMinutes(start, 2000, twoShift);
    expect(workingMinutesBetween(start, end, twoShift)).toBe(2000);
  });
});

describe('isWithinShift / nextShiftStart', () => {
  it('knows shift hours for quiet rules', () => {
    expect(isWithinShift(at('2026-12-01', 10), twoShift)).toBe(true);
    expect(isWithinShift(at('2026-12-01', 22), twoShift)).toBe(false); // end is exclusive
    expect(isWithinShift(at('2026-12-01', 5, 59), twoShift)).toBe(false);
    expect(isWithinShift(at('2026-12-06', 10), twoShift)).toBe(false); // Sunday
    expect(isWithinShift(at('2026-12-25', 10), twoShift)).toBe(false); // holiday
  });
  it('handles midnight-crossing shifts', () => {
    expect(isWithinShift(at('2026-12-05', 3), roundClock)).toBe(true); // Friday night shift
    expect(isWithinShift(at('2026-12-07', 3), roundClock)).toBe(false); // Sunday night: off
    expect(isWithinShift(at('2026-12-08', 3), roundClock)).toBe(true);
  });
  it('finds the next shift start', () => {
    expect(iso(nextShiftStart(at('2026-12-05', 23), twoShift))).toBe(iso(at('2026-12-07', 6)));
    expect(iso(nextShiftStart(at('2026-12-01', 10), twoShift))).toBe(iso(at('2026-12-01', 10)));
  });
});

describe('computeDueAt', () => {
  it('uses the clock or the working calendar', () => {
    const eventAt = at('2026-12-01', 20);
    expect(iso(computeDueAt({ eventAt, dueAfterMinutes: 240, calendar: 'clock', cal: twoShift }))).toBe(iso(at('2026-12-02', 0)));
    expect(iso(computeDueAt({ eventAt, dueAfterMinutes: 240, calendar: 'working', cal: twoShift }))).toBe(iso(at('2026-12-02', 8)));
  });
});

describe('computeReminderTimes', () => {
  it('builds the reminder ladder', () => {
    const r = computeReminderTimes(at('2026-12-01', 9), at('2026-12-01', 17), [120, 60, 600], 60, at('2026-12-01', 19, 30));
    expect(r.map((x) => [x.kind, iso(x.at)])).toEqual([
      ['created', iso(at('2026-12-01', 9))],
      ['before_due', iso(at('2026-12-01', 15))],
      ['before_due', iso(at('2026-12-01', 16))],
      ['due', iso(at('2026-12-01', 17))],
      ['overdue', iso(at('2026-12-01', 18))],
      ['overdue', iso(at('2026-12-01', 19))],
    ]);
  });
  it('does not repeat when the repeat interval is zero and drops duplicates', () => {
    const r = computeReminderTimes(at('2026-12-01', 9), at('2026-12-01', 10), [60], 0, at('2026-12-02', 0));
    expect(r.map((x) => x.kind)).toEqual(['created', 'due']);
  });
});
