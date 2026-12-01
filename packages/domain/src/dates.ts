/**
 * Date helpers, always in IST (Asia/Kolkata, fixed UTC+05:30, no DST).
 *
 * We do offset arithmetic directly instead of relying on `Intl` time-zone data,
 * so results are identical on any server regardless of its locale/ICU build.
 *
 * Calendar dates (no time) are passed around as 'YYYY-MM-DD' strings.
 */

/** IST offset from UTC in minutes. */
export const IST_OFFSET_MINUTES = 330;
export const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60_000;
export const MS_PER_DAY = 86_400_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface IstParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
  weekday: number;
}

function assertValid(d: Date): void {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) throw new RangeError('Invalid Date');
}

/** Break an instant into IST wall-clock parts. */
export function istParts(d: Date): IstParts {
  assertValid(d);
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth() + 1,
    day: s.getUTCDate(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
    second: s.getUTCSeconds(),
    weekday: s.getUTCDay(),
  };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** "01 Dec 2026" (DD Mon YYYY) in IST. */
export function formatDate(d: Date): string {
  const p = istParts(d);
  return `${pad2(p.day)} ${MONTHS[p.month - 1]} ${p.year}`;
}

/** "01 Dec 2026, 14:05" in IST (24-hour clock). */
export function formatDateTime(d: Date): string {
  const p = istParts(d);
  return `${formatDate(d)}, ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** 'YYYY-MM-DD' of the IST calendar day containing the instant. */
export function toIstDateString(d: Date): string {
  const p = istParts(d);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse 'YYYY-MM-DD' into numeric parts, validating the calendar date. */
export function parseDateString(s: string): { year: number; month: number; day: number } {
  const m = DATE_RE.exec(s);
  if (!m) throw new RangeError(`Invalid date string "${s}" (expected YYYY-MM-DD)`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    throw new RangeError(`Invalid calendar date "${s}"`);
  }
  return { year, month, day };
}

/** Instant of IST midnight (00:00) at the start of the given calendar date. */
export function istStartOfDay(date: string): Date {
  const { year, month, day } = parseDateString(date);
  return new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MS);
}

/** Last millisecond (23:59:59.999 IST) of the given calendar date. */
export function istEndOfDay(date: string): Date {
  return new Date(istStartOfDay(date).getTime() + MS_PER_DAY - 1);
}

/** Instant for an IST wall-clock time on a calendar date, e.g. ('2026-12-01', 9, 30). */
export function istDateTime(date: string, hour = 0, minute = 0): Date {
  return new Date(istStartOfDay(date).getTime() + (hour * 60 + minute) * 60_000);
}

/** Add (or subtract) whole calendar days to a 'YYYY-MM-DD' string. */
export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new RangeError('addDays: days must be an integer');
  const { year, month, day } = parseDateString(date);
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * Add calendar years. 29 Feb maps to 28 Feb in a non-leap target year.
 * ASSUMPTION: 29 Feb + N years lands on 28 Feb (not 1 Mar) when the target year is not leap.
 */
export function addYears(date: string, years: number): string {
  const { year, month, day } = parseDateString(date);
  const y = year + years;
  const lastDay = new Date(Date.UTC(y, month, 0)).getUTCDate();
  return `${y}-${pad2(month)}-${pad2(Math.min(day, lastDay))}`;
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDays(from: string, to: string): number {
  const a = parseDateString(from);
  const b = parseDateString(to);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / MS_PER_DAY);
}

/** Day of week (0 = Sunday) of a calendar date. */
export function weekdayOf(date: string): number {
  const { year, month, day } = parseDateString(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export interface FiscalYear {
  /** e.g. '2026-27' */
  code: string;
  /** IST 00:00 on 1 April */
  start: Date;
  /** IST 23:59:59.999 on 31 March */
  end: Date;
  startYear: number;
}

/** Indian financial year (April–March, IST) containing the instant. */
export function fiscalYearOf(d: Date): FiscalYear {
  const p = istParts(d);
  const startYear = p.month >= 4 ? p.year : p.year - 1;
  return fiscalYearFromStartYear(startYear);
}

/** Fiscal year starting 1 April of `startYear`. */
export function fiscalYearFromStartYear(startYear: number): FiscalYear {
  return {
    code: `${startYear}-${pad2((startYear + 1) % 100)}`,
    start: istStartOfDay(`${startYear}-04-01`),
    end: istEndOfDay(`${startYear + 1}-03-31`),
    startYear,
  };
}
