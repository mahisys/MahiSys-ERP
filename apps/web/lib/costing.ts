/** Standard vs actual job cost by element (SPEC §8.12 job costing). All money in paise (bigint). */
import { toPaise } from '@mahisys/ui';

/** The elements a work order's standard is built from (the API totals actual cost over the same set). */
export const COST_ELEMENTS: { key: string; label: string }[] = [
  { key: 'material', label: 'Material' },
  { key: 'machine', label: 'Machining' },
  { key: 'labour', label: 'Labour' },
  { key: 'jobwork', label: 'Job work' },
  { key: 'overhead', label: 'Overhead' },
];

export interface VarianceRow {
  key: string;
  label: string;
  standard: bigint;
  actual: bigint;
  /** actual − standard: positive is over standard (adverse). */
  variance: bigint;
  /** Variance as a percent of standard, one decimal; null when there is no standard. */
  percent: number | null;
}

const pct = (part: bigint, base: bigint) => (base === 0n ? null : Number((part * 1000n) / base) / 10);

type Breakdown = Record<string, string | number | null | undefined>;

/** True when the API sent an element-wise standard (older work orders have an empty object). */
export const hasStandardBreakdown = (b: Breakdown | null | undefined): b is Breakdown => !!b && COST_ELEMENTS.some((e) => toPaise(b[e.key] ?? null) !== null);

/** One row per cost element in COST_ELEMENTS order, plus totals. Other keys (fg, scrap) are ignored. */
export function costVariance(standard: Breakdown, actual: Breakdown) {
  const rows: VarianceRow[] = COST_ELEMENTS.map(({ key, label }) => {
    const s = toPaise(standard[key] ?? null) ?? 0n;
    const a = toPaise(actual[key] ?? null) ?? 0n;
    return { key, label, standard: s, actual: a, variance: a - s, percent: pct(a - s, s) };
  });
  const totStd = rows.reduce((t, r) => t + r.standard, 0n);
  const totAct = rows.reduce((t, r) => t + r.actual, 0n);
  return { rows, total: { standard: totStd, actual: totAct, variance: totAct - totStd, percent: pct(totAct - totStd, totStd) } };
}
