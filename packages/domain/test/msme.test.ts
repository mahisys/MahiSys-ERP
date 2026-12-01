import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MSME_LIMIT_WITH_AGREEMENT_DAYS as WITH,
  DEFAULT_MSME_LIMIT_WITHOUT_AGREEMENT_DAYS as WITHOUT,
  alertDates,
  daysRemaining,
  msmeDueDate,
} from '../src';

const limits = { limitWithoutAgreementDays: WITHOUT, limitWithAgreementDays: WITH };

describe('msmeDueDate', () => {
  it('caps at 15 days without a written agreement', () => {
    expect(msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: 30, hasWrittenAgreement: false, ...limits })).toEqual({
      dueDate: '2026-12-16',
      appliedDays: 15,
      capDays: 15,
      capped: true,
    });
  });
  it('uses agreed days up to 45 with an agreement', () => {
    expect(msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: 30, hasWrittenAgreement: true, ...limits }).dueDate).toBe('2026-12-31');
    const r = msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: 60, hasWrittenAgreement: true, ...limits });
    expect(r).toMatchObject({ dueDate: '2027-01-15', appliedDays: 45, capped: true });
  });
  it('uses shorter agreed days and the cap when none agreed', () => {
    expect(msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: 7, hasWrittenAgreement: false, ...limits }).dueDate).toBe('2026-12-08');
    expect(msmeDueDate({ acceptanceDate: '2026-12-01', hasWrittenAgreement: true, ...limits }).dueDate).toBe('2027-01-15');
  });
  it('takes the limits from settings', () => {
    expect(
      msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: 30, hasWrittenAgreement: false, limitWithoutAgreementDays: 20, limitWithAgreementDays: 40 })
        .dueDate,
    ).toBe('2026-12-21');
  });
  it('rejects invalid agreed days', () => {
    expect(() => msmeDueDate({ acceptanceDate: '2026-12-01', agreedDays: -1, hasWrittenAgreement: true, ...limits })).toThrow();
  });
});

describe('daysRemaining and alertDates', () => {
  it('counts days to due (negative when overdue)', () => {
    expect(daysRemaining('2026-12-16', '2026-12-01')).toBe(15);
    expect(daysRemaining('2026-12-16', '2026-12-20')).toBe(-4);
  });
  it('gives alert dates 10 and 3 days before', () => {
    expect(alertDates('2026-12-16', [10, 3])).toEqual(['2026-12-06', '2026-12-13']);
    expect(alertDates('2026-12-16')).toEqual(['2026-12-06', '2026-12-13']);
  });
});
