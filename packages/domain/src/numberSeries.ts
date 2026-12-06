/**
 * Document number series (SPEC 2.7: number series are metadata).
 * Examples: 'INV/26-27/00127', 'SO-2284'.
 */

export interface NumberSeriesFormat {
  prefix: string;
  /** Minimum digits; the running number is zero-padded to this width (0 = no padding) */
  padding: number;
  /** Full fiscal-year code, e.g. '2026-27' */
  fiscalYearCode?: string;
  includeFy: boolean;
  separator: string;
}

/** '2026-27' → '26-27' */
export function shortFyCode(fiscalYearCode: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(fiscalYearCode);
  if (!m) throw new RangeError(`Invalid fiscal year code "${fiscalYearCode}" (expected e.g. 2026-27)`);
  return `${m[1].slice(2)}-${m[2]}`;
}

export function formatDocNo(fmt: NumberSeriesFormat, n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('Document number must be a positive integer');
  const parts: string[] = [];
  if (fmt.prefix) parts.push(fmt.prefix);
  if (fmt.includeFy) {
    if (!fmt.fiscalYearCode) throw new RangeError('fiscalYearCode is required when includeFy is set');
    parts.push(shortFyCode(fmt.fiscalYearCode));
  }
  parts.push(String(n).padStart(Math.max(0, fmt.padding), '0'));
  return parts.join(fmt.separator);
}

export type NumberResetRule = 'never' | 'fiscal_year';

/** Next running number; restarts at 1 when the series resets per fiscal year and the year changed. */
export function nextNumber(
  current: number,
  resetRule: NumberResetRule,
  lastFy: string | undefined,
  currentFy: string,
): number {
  if (resetRule === 'fiscal_year' && lastFy !== currentFy) return 1;
  return current + 1;
}
