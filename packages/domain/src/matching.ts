/**
 * Document matching: customer PO vs quotation (SPEC 8.1) and three-way match
 * PO / GRN / vendor bill (SPEC 8.12). Tolerances come from settings.
 */
import { diffDays } from './dates';
import { roundQty } from './quantity';

export interface QuoteOrPoLine {
  /** Key used to pair lines, usually the item code (or customer part number) */
  itemCode: string;
  qty: number;
  ratePaise: bigint;
  taxPercent: number;
  /** 'YYYY-MM-DD' */
  deliveryDate?: string;
  /** e.g. '30 days' or a code; compared as text */
  paymentTerms?: string;
}

export interface QuoteTolerances {
  /** Allowed rate deviation in percent (default 0) */
  ratePercent?: number;
  /** Allowed quantity deviation in percent (default 0) */
  qtyPercent?: number;
  /** Delivery date may be this many days later than quoted (default 0) */
  deliveryDays?: number;
}

export type PoQuoteField = 'rate' | 'qty' | 'tax' | 'delivery_date' | 'payment_terms' | 'not_in_quote' | 'missing_in_po';

export interface PoQuoteMismatch {
  itemCode: string;
  field: PoQuoteField;
  quoteValue?: string;
  poValue?: string;
  message: string;
}

/** Relative deviation |a − b| / b in percent (b = 0 → 0 when equal, else Infinity). */
function deviationPercent(actual: number, expected: number): number {
  if (expected === 0) return actual === 0 ? 0 : Infinity;
  return (Math.abs(actual - expected) / Math.abs(expected)) * 100;
}

const EPS = 1e-9;

/** Compare a customer PO with the quotation it refers to, line by line. */
export function comparePoToQuote(
  quoteLines: QuoteOrPoLine[],
  poLines: QuoteOrPoLine[],
  tolerances: QuoteTolerances = {},
): PoQuoteMismatch[] {
  const out: PoQuoteMismatch[] = [];
  const quoteBy = new Map(quoteLines.map((q) => [q.itemCode, q]));
  const poKeys = new Set(poLines.map((p) => p.itemCode));
  for (const po of poLines) {
    const q = quoteBy.get(po.itemCode);
    if (!q) {
      out.push({ itemCode: po.itemCode, field: 'not_in_quote', poValue: po.itemCode, message: `${po.itemCode} is on the PO but was not quoted.` });
      continue;
    }
    if (deviationPercent(Number(po.ratePaise), Number(q.ratePaise)) > (tolerances.ratePercent ?? 0) + EPS) {
      out.push({ itemCode: po.itemCode, field: 'rate', quoteValue: String(q.ratePaise), poValue: String(po.ratePaise), message: `${po.itemCode}: PO rate differs from the quoted rate.` });
    }
    if (deviationPercent(po.qty, q.qty) > (tolerances.qtyPercent ?? 0) + EPS) {
      out.push({ itemCode: po.itemCode, field: 'qty', quoteValue: String(q.qty), poValue: String(po.qty), message: `${po.itemCode}: PO quantity ${po.qty} differs from the quoted ${q.qty}.` });
    }
    if (Math.abs(po.taxPercent - q.taxPercent) > EPS) {
      out.push({ itemCode: po.itemCode, field: 'tax', quoteValue: String(q.taxPercent), poValue: String(po.taxPercent), message: `${po.itemCode}: PO tax ${po.taxPercent}% differs from the quoted ${q.taxPercent}%.` });
    }
    if (q.deliveryDate && po.deliveryDate) {
      // ASSUMPTION: a PO asking for EARLIER delivery than quoted is a mismatch; later is allowed within tolerance.
      const late = diffDays(q.deliveryDate, po.deliveryDate);
      if (late < 0 || late > (tolerances.deliveryDays ?? 0)) {
        out.push({ itemCode: po.itemCode, field: 'delivery_date', quoteValue: q.deliveryDate, poValue: po.deliveryDate, message: `${po.itemCode}: PO delivery date ${po.deliveryDate} differs from the quoted ${q.deliveryDate}.` });
      }
    }
    if ((q.paymentTerms ?? '') !== (po.paymentTerms ?? '') && q.paymentTerms !== undefined && po.paymentTerms !== undefined) {
      out.push({ itemCode: po.itemCode, field: 'payment_terms', quoteValue: q.paymentTerms, poValue: po.paymentTerms, message: `${po.itemCode}: PO payment terms "${po.paymentTerms}" differ from the quoted "${q.paymentTerms}".` });
    }
  }
  for (const q of quoteLines) {
    if (!poKeys.has(q.itemCode)) {
      out.push({ itemCode: q.itemCode, field: 'missing_in_po', quoteValue: q.itemCode, message: `${q.itemCode} was quoted but is not on the PO.` });
    }
  }
  return out;
}

export interface MatchPoLine {
  lineKey: string;
  itemCode?: string;
  qty: number;
  ratePaise: bigint;
}
export interface MatchGrnLine {
  lineKey: string;
  acceptedQty: number;
}
export interface MatchBillLine {
  lineKey: string;
  qty: number;
  ratePaise: bigint;
}

export type ThreeWayStatus = 'matched' | 'qty_mismatch' | 'rate_mismatch' | 'missing_grn' | 'missing_po';

export interface ThreeWayLineResult {
  lineKey: string;
  status: ThreeWayStatus;
  /** Every problem found on the line (status shows the most serious) */
  issues: ThreeWayStatus[];
  poQty?: number;
  grnQty: number;
  billQty: number;
  poRatePaise?: bigint;
  billRatePaise: bigint;
}

export interface ThreeWayResult {
  lines: ThreeWayLineResult[];
  overall: 'matched' | 'mismatch';
}

/**
 * Three-way match per bill line against the PO line and the accepted GRN quantity (summed).
 * ASSUMPTION: billing LESS than received is a partial bill and passes; only over-billing beyond
 * `qtyTolerancePercent` of accepted GRN qty is a quantity mismatch. Rate is checked both ways.
 */
export function threeWayMatch(
  poLines: MatchPoLine[],
  grnLines: MatchGrnLine[],
  billLines: MatchBillLine[],
  tol: { qtyTolerancePercent: number; rateTolerancePercent: number },
): ThreeWayResult {
  const poBy = new Map(poLines.map((p) => [p.lineKey, p]));
  const grnQty = new Map<string, number>();
  for (const g of grnLines) grnQty.set(g.lineKey, roundQty((grnQty.get(g.lineKey) ?? 0) + g.acceptedQty));
  const billBy = new Map<string, MatchBillLine>();
  for (const b of billLines) {
    const prev = billBy.get(b.lineKey);
    // Several bill rows on the same PO line: add quantities, keep the highest rate for the check.
    billBy.set(
      b.lineKey,
      prev ? { lineKey: b.lineKey, qty: roundQty(prev.qty + b.qty), ratePaise: prev.ratePaise > b.ratePaise ? prev.ratePaise : b.ratePaise } : b,
    );
  }
  const lines: ThreeWayLineResult[] = [];
  for (const b of billBy.values()) {
    const po = poBy.get(b.lineKey);
    const g = grnQty.get(b.lineKey) ?? 0;
    const issues: ThreeWayStatus[] = [];
    if (!po) issues.push('missing_po');
    if (g <= 0) issues.push('missing_grn');
    else if (b.qty > g * (1 + tol.qtyTolerancePercent / 100) + EPS) issues.push('qty_mismatch');
    if (po && deviationPercent(Number(b.ratePaise), Number(po.ratePaise)) > tol.rateTolerancePercent + EPS) {
      issues.push('rate_mismatch');
    }
    lines.push({
      lineKey: b.lineKey,
      status: issues[0] ?? 'matched',
      issues,
      poQty: po?.qty,
      grnQty: g,
      billQty: b.qty,
      poRatePaise: po?.ratePaise,
      billRatePaise: b.ratePaise,
    });
  }
  return { lines, overall: lines.every((l) => l.status === 'matched') ? 'matched' : 'mismatch' };
}
