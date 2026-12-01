/**
 * Working-calendar SLA math (SPEC 6.2). All shift times are IST wall-clock.
 *
 * ASSUMPTION: a shift whose end is at or before its start crosses midnight and belongs to the day it
 * STARTS on: e.g. a 22:00–06:00 shift on a working Friday runs into Saturday morning even if
 * Saturday is a holiday or weekly off. Overlapping shifts are merged.
 */
import { addDays, istDateTime, toIstDateString, weekdayOf } from './dates';

export interface Shift {
  /** 'HH:MM' IST */
  start: string;
  /** 'HH:MM' IST; at or before `start` means the shift ends the next day */
  end: string;
}

export interface WorkingCalendar {
  shifts: Shift[];
  /** 0 = Sunday … 6 = Saturday */
  workingWeekdays: number[];
  /** 'YYYY-MM-DD' */
  holidays: string[];
}

/** Safety limit on how far the calculations search for working time. */
const MAX_SEARCH_DAYS = 3660;

function parseHm(s: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m || Number(m[1]) > 24 || Number(m[2]) > 59 || (Number(m[1]) === 24 && Number(m[2]) !== 0)) {
    throw new RangeError(`Invalid shift time "${s}" (expected HH:MM)`);
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

function isWorkingDay(date: string, cal: WorkingCalendar): boolean {
  return cal.workingWeekdays.includes(weekdayOf(date)) && !cal.holidays.includes(date);
}

type Interval = [number, number]; // [startMs, endMs)

/** Working intervals of shifts that START on `date`. */
function intervalsForDay(date: string, cal: WorkingCalendar): Interval[] {
  if (!isWorkingDay(date, cal)) return [];
  return cal.shifts.map((s) => {
    const a = parseHm(s.start);
    let b = parseHm(s.end);
    if (b <= a) b += 24 * 60;
    const start = istDateTime(date).getTime() + a * 60_000;
    return [start, start + (b - a) * 60_000] as Interval;
  });
}

/** Merged, sorted working intervals covering the days [fromDate, fromDate + days). */
function intervalsBetween(fromDate: string, days: number, cal: WorkingCalendar): Interval[] {
  const all: Interval[] = [];
  for (let i = 0; i < days; i++) all.push(...intervalsForDay(addDays(fromDate, i), cal));
  all.sort((x, y) => x[0] - y[0]);
  const merged: Interval[] = [];
  for (const iv of all) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  return merged;
}

function assertCalendar(cal: WorkingCalendar): void {
  if (cal.shifts.length === 0) throw new RangeError('Working calendar has no shifts');
  if (cal.workingWeekdays.length === 0) throw new RangeError('Working calendar has no working weekdays');
}

/** Iterate merged intervals from the day before `start` onward, in chunks. */
function* intervalsFrom(start: Date, cal: WorkingCalendar): Generator<Interval> {
  assertCalendar(cal);
  // Start one day earlier to catch a midnight-crossing shift that began yesterday.
  let day = addDays(toIstDateString(start), -1);
  const CHUNK = 31;
  let lastEnd = -Infinity;
  for (let searched = 0; searched < MAX_SEARCH_DAYS; searched += CHUNK) {
    // Fetch one extra day so a shift crossing the chunk boundary merges correctly.
    const ivs = intervalsBetween(day, CHUNK + 1, cal);
    const boundary = istDateTime(addDays(day, CHUNK)).getTime();
    for (const iv of ivs) {
      if (iv[0] >= boundary) break; // next chunk will yield it
      const s = Math.max(iv[0], lastEnd);
      if (iv[1] > s) {
        yield [s, iv[1]];
        lastEnd = iv[1];
      }
    }
    day = addDays(day, CHUNK);
  }
  throw new RangeError('No working time found within the search limit; check the calendar');
}

/** Add working minutes to `start`. Counting begins at the next shift start if `start` is outside a shift. */
export function addWorkingMinutes(start: Date, minutes: number, cal: WorkingCalendar): Date {
  if (minutes < 0) throw new RangeError('addWorkingMinutes: minutes must be non-negative');
  // ASSUMPTION: adding 0 minutes returns the start instant unchanged, even outside shift hours.
  if (minutes === 0) return new Date(start.getTime());
  let left = minutes * 60_000;
  const t0 = start.getTime();
  for (const [a, b] of intervalsFrom(start, cal)) {
    if (b <= t0) continue;
    const s = Math.max(a, t0);
    const avail = b - s;
    if (left <= avail) return new Date(s + left);
    left -= avail;
  }
  /* istanbul ignore next */
  throw new RangeError('unreachable');
}

/** Working minutes between two instants (negative if `b` is before `a`). */
export function workingMinutesBetween(a: Date, b: Date, cal: WorkingCalendar): number {
  if (b.getTime() < a.getTime()) return -workingMinutesBetween(b, a, cal);
  const t0 = a.getTime();
  const t1 = b.getTime();
  let total = 0;
  for (const [s, e] of intervalsFrom(a, cal)) {
    if (s >= t1) break;
    if (e <= t0) continue;
    total += Math.min(e, t1) - Math.max(s, t0);
  }
  return total / 60_000;
}

/** True when the instant falls inside a working shift (used for quiet hours). */
export function isWithinShift(at: Date, cal: WorkingCalendar): boolean {
  const t = at.getTime();
  for (const [s, e] of intervalsFrom(at, cal)) {
    if (s > t) return false;
    if (t >= s && t < e) return true;
  }
  return false;
}

/** Next instant at or after `at` that is inside a shift. */
export function nextShiftStart(at: Date, cal: WorkingCalendar): Date {
  const t = at.getTime();
  for (const [s, e] of intervalsFrom(at, cal)) {
    if (e <= t) continue;
    return new Date(Math.max(s, t));
  }
  /* istanbul ignore next */
  throw new RangeError('unreachable');
}

export interface DueAtInput {
  eventAt: Date;
  dueAfterMinutes: number;
  calendar: 'working' | 'clock';
  cal: WorkingCalendar;
}

/** SLA due time: event time + minutes, counted on the working calendar or the clock. */
export function computeDueAt(input: DueAtInput): Date {
  if (input.calendar === 'clock') return new Date(input.eventAt.getTime() + input.dueAfterMinutes * 60_000);
  return addWorkingMinutes(input.eventAt, input.dueAfterMinutes, input.cal);
}

export type ReminderKind = 'created' | 'before_due' | 'due' | 'overdue';

export interface ReminderTime {
  at: Date;
  kind: ReminderKind;
}

/**
 * Reminder ladder (SPEC 6.2): on creation, at each offset before due, at due, then every
 * `overdueRepeatMinutes` while overdue up to and including `until`. Sorted, de-duplicated.
 * ASSUMPTION: offsets that would fall before creation are skipped; offsets are clock minutes.
 */
export function computeReminderTimes(
  createdAt: Date,
  dueAt: Date,
  offsetsBeforeDueMinutes: number[],
  overdueRepeatMinutes: number,
  until: Date,
): ReminderTime[] {
  const out: ReminderTime[] = [{ at: new Date(createdAt.getTime()), kind: 'created' }];
  const c = createdAt.getTime();
  const d = dueAt.getTime();
  for (const off of offsetsBeforeDueMinutes) {
    const t = d - off * 60_000;
    if (off > 0 && t > c) out.push({ at: new Date(t), kind: 'before_due' });
  }
  if (d > c) out.push({ at: new Date(d), kind: 'due' });
  if (overdueRepeatMinutes > 0) {
    for (let t = d + overdueRepeatMinutes * 60_000; t <= until.getTime(); t += overdueRepeatMinutes * 60_000) {
      out.push({ at: new Date(t), kind: 'overdue' });
    }
  }
  out.sort((x, y) => x.at.getTime() - y.at.getTime());
  return out.filter((r, i) => i === 0 || r.at.getTime() !== out[i - 1].at.getTime());
}

