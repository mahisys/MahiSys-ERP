import { describe, expect, it } from 'vitest';
import {
  addDays,
  addYears,
  diffDays,
  fiscalYearOf,
  formatDate,
  formatDateTime,
  istDateTime,
  istEndOfDay,
  istStartOfDay,
  parseDateString,
  toIstDateString,
  weekdayOf,
} from '../src';

describe('IST formatting', () => {
  it('formats DD Mon YYYY in IST', () => {
    expect(formatDate(new Date('2026-12-01T06:00:00Z'))).toBe('01 Dec 2026');
    // 20:00 UTC on 30 Nov is 01:30 IST on 1 Dec
    expect(formatDate(new Date('2026-11-30T20:00:00Z'))).toBe('01 Dec 2026');
    expect(formatDate(new Date('2026-11-30T18:29:59Z'))).toBe('30 Nov 2026');
    expect(formatDateTime(new Date('2026-12-01T08:35:00Z'))).toBe('01 Dec 2026, 14:05');
  });
  it('gives the IST calendar date string', () => {
    expect(toIstDateString(new Date('2026-11-30T18:30:00Z'))).toBe('2026-12-01');
    expect(toIstDateString(new Date('2026-11-30T18:29:59.999Z'))).toBe('2026-11-30');
  });
  it('rejects invalid dates', () => {
    expect(() => formatDate(new Date('nope'))).toThrow();
    expect(() => parseDateString('2026-02-30')).toThrow();
    expect(() => parseDateString('01-12-2026')).toThrow();
  });
});

describe('fiscal year', () => {
  it('runs April to March in IST', () => {
    const fy = fiscalYearOf(new Date('2026-12-01T00:00:00Z'));
    expect(fy.code).toBe('2026-27');
    expect(fy.start.toISOString()).toBe('2026-03-31T18:30:00.000Z');
    expect(fy.end.toISOString()).toBe('2027-03-31T18:29:59.999Z');
  });
  it('switches at IST midnight on 1 April', () => {
    expect(fiscalYearOf(new Date('2027-03-31T18:29:59Z')).code).toBe('2026-27');
    expect(fiscalYearOf(new Date('2027-03-31T18:30:00Z')).code).toBe('2027-28');
    expect(fiscalYearOf(new Date('2027-02-15T00:00:00Z')).code).toBe('2026-27');
    expect(fiscalYearOf(new Date('2099-06-01T00:00:00Z')).code).toBe('2099-00');
  });
});

describe('calendar date arithmetic', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(diffDays('2026-12-01', '2027-01-01')).toBe(31);
    expect(diffDays('2027-01-01', '2026-12-01')).toBe(-31);
  });
  it('adds years with Feb 29 clamped', () => {
    expect(addYears('2028-02-29', 1)).toBe('2029-02-28');
    expect(addYears('2026-12-01', 3)).toBe('2029-12-01');
  });
  it('gives weekday and IST day bounds', () => {
    expect(weekdayOf('2026-12-01')).toBe(2); // Tuesday
    expect(istStartOfDay('2026-12-01').toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(istEndOfDay('2026-12-01').toISOString()).toBe('2026-12-01T18:29:59.999Z');
    expect(istDateTime('2026-12-01', 9, 30).toISOString()).toBe('2026-12-01T04:00:00.000Z');
  });
});
