/**
 * MSME vendor payment due date (SPEC 8.12; MSMED Act s.15 style rule).
 * due = acceptance date + min(agreed days, statutory cap); cap depends on whether a written
 * agreement exists. Caps come from settings (defaults below need verification).
 */
import { addDays, diffDays } from './dates';

// needs_verification: statutory cap without a written agreement (days).
export const DEFAULT_MSME_LIMIT_WITHOUT_AGREEMENT_DAYS = 15;
// needs_verification: statutory cap with a written agreement (days).
export const DEFAULT_MSME_LIMIT_WITH_AGREEMENT_DAYS = 45;
/** Default alert offsets before the due date (SPEC 6.5: 10 and 3 days). */
export const DEFAULT_MSME_ALERT_DAYS = [10, 3];

export interface MsmeDueInput {
  /** 'YYYY-MM-DD' — date of acceptance (or deemed acceptance) of goods/services */
  acceptanceDate: string;
  agreedDays?: number;
  hasWrittenAgreement: boolean;
  limitWithoutAgreementDays: number;
  limitWithAgreementDays: number;
}

export interface MsmeDue {
  dueDate: string;
  appliedDays: number;
  capDays: number;
  /** True when the agreed credit period was cut down to the statutory cap */
  capped: boolean;
}

export function msmeDueDate(input: MsmeDueInput): MsmeDue {
  const capDays = input.hasWrittenAgreement ? input.limitWithAgreementDays : input.limitWithoutAgreementDays;
  if (input.agreedDays !== undefined && (input.agreedDays < 0 || !Number.isInteger(input.agreedDays))) {
    throw new RangeError('Agreed days must be a non-negative whole number');
  }
  // ASSUMPTION: with no agreed period, the cap itself is the credit period.
  const agreed = input.agreedDays ?? capDays;
  const appliedDays = Math.min(agreed, capDays);
  return {
    dueDate: addDays(input.acceptanceDate, appliedDays),
    appliedDays,
    capDays,
    capped: agreed > capDays,
  };
}

/** Days from `today` to `due` (negative when overdue). */
export function daysRemaining(due: string, today: string): number {
  return diffDays(today, due);
}

/** Alert dates `n` days before due, for each n (e.g. [10, 3]); sorted ascending. */
export function alertDates(due: string, daysBefore: number[] = DEFAULT_MSME_ALERT_DAYS): string[] {
  return [...new Set(daysBefore.map((n) => addDays(due, -n)))].sort();
}
