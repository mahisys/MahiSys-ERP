/**
 * Display helpers. Money arrives from the API as integer paise in strings (bigint on the
 * server) and is never converted to a float: we parse it with BigInt and format with the
 * domain package's Indian lakh/crore grouping. Dates are shown as DD Mon YYYY in IST.
 */
import { formatINR, formatDate as domainFormatDate, istParts, groupIndian } from '@mahisys/domain';

export type PaiseInput = string | number | bigint | null | undefined;

/** Parse an API paise value into bigint. Non-integer input is rejected (returns null). */
export function toPaise(v: PaiseInput): bigint | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v) : null;
  return /^-?\d+$/.test(v.trim()) ? BigInt(v.trim()) : null;
}

export interface MoneyOptions {
  /** "₹4.82 Cr" / "₹18.4 L" form. */
  compact?: boolean;
  /** Decimal places for the full form (default 0: whole rupees, as on the reference screens). */
  decimals?: 0 | 1 | 2;
  /** Drop the ₹ sign (table columns whose header already says ₹). */
  plain?: boolean;
  /** Show a leading + for positive values (variances). */
  signed?: boolean;
}

/** Format paise as Indian rupees. Missing values render as an em dash. */
export function formatMoney(v: PaiseInput, opts: MoneyOptions = {}): string {
  const p = toPaise(v);
  if (p === null) return '—';
  let s = opts.compact ? formatINR(p, { compact: true }) : formatINR(p, { decimals: opts.decimals ?? 0 });
  if (opts.plain) s = s.replace('₹', '');
  if (opts.signed && p > 0n) s = `+${s}`;
  return s;
}

/** Rupees in lakh with one decimal, e.g. 18402400 paise → "1.8" (accounts screens: "figures in ₹ lakh"). */
export function formatLakh(v: PaiseInput, decimals = 1): string {
  const p = toPaise(v);
  if (p === null) return '—';
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const scale = 10n ** BigInt(decimals);
  // paise → lakh: divide by 1,00,00,000 (1 lakh rupees = 10^7 paise), rounded half-up.
  const scaled = (abs * scale * 2n + 10_000_000n) / 20_000_000n;
  const int = groupIndian((scaled / scale).toString());
  const frac = decimals ? `.${(scaled % scale).toString().padStart(decimals, '0')}` : '';
  return `${neg ? '-' : ''}${int}${frac}`;
}

/** Quantities: Indian digit grouping, up to 2 decimals, optional unit (lower-cased like "nos", "kg"). */
export function formatQty(v: string | number | null | undefined, uom?: string | null): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  const neg = n < 0;
  const [i, f] = Math.abs(n).toFixed(2).split('.');
  const frac = f.replace(/0+$/, '');
  const s = `${neg ? '-' : ''}${groupIndian(i)}${frac ? `.${frac}` : ''}`;
  return uom ? `${s} ${unitLabel(uom)}` : s;
}

export function unitLabel(uom: string): string {
  const u = uom.toLowerCase();
  return u === 'kgs' ? 'kg' : u;
}

const toDate = (v: string | Date | null | undefined): Date | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "01 Dec 2026" (IST). */
export function formatDate(v: string | Date | null | undefined): string {
  const d = toDate(v);
  return d ? domainFormatDate(d) : '—';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "1 Dec" (IST) for dense tables. */
export function formatDayMonth(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '—';
  const p = istParts(d);
  return `${p.day} ${MONTHS[p.month - 1]}`;
}

/** "Tuesday, 1 Dec" (IST). */
export function formatLongDay(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '—';
  const p = istParts(d);
  return `${DAYS[p.weekday]}, ${p.day} ${MONTHS[p.month - 1]}`;
}

/** "14:51" or "14:51:52" (IST, 24 h). */
export function formatTime(v: string | Date | null | undefined, seconds = false): string {
  const d = toDate(v);
  if (!d) return '—';
  const p = istParts(d);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(p.hour)}:${pad(p.minute)}${seconds ? `:${pad(p.second)}` : ''}`;
}

/** "01 Dec 2026, 14:05" (IST). */
export function formatDateTime(v: string | Date | null | undefined): string {
  const d = toDate(v);
  return d ? `${domainFormatDate(d)}, ${formatTime(d)}` : '—';
}

/** snake_case status → "Partially dispatched". */
export function humanize(s: string | null | undefined): string {
  if (!s) return '—';
  const t = s.replace(/_/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Whole days between two instants (b − a), by IST calendar day. */
export function daysBetween(a: string | Date, b: string | Date): number {
  const da = toDate(a);
  const db = toDate(b);
  if (!da || !db) return 0;
  const day = (d: Date) => {
    const p = istParts(d);
    return Date.UTC(p.year, p.month - 1, p.day);
  };
  return Math.round((day(db) - day(da)) / 86_400_000);
}
