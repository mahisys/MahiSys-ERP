/**
 * Job-work challan reconciliation and statutory return clock (SPEC 8.8).
 */
import { addYears } from './dates';
import { roundQty } from './quantity';

// needs_verification: return limit for inputs sent for job work (years).
export const DEFAULT_JOBWORK_INPUTS_YEARS = 1;
// needs_verification: return limit for capital goods sent for job work (years).
export const DEFAULT_JOBWORK_CAPITAL_GOODS_YEARS = 3;

export interface ChallanQuantities {
  sentQty: number;
  receivedProcessedQty: number;
  processLossQty: number;
  scrapReturnedQty: number;
}

export interface ChallanBalance {
  /** sent − (processed received + process loss + scrap returned); > 0 still at vendor, < 0 over-accounted */
  unexplainedQty: number;
  accountedQty: number;
}

export function challanBalance(q: ChallanQuantities): ChallanBalance {
  for (const [k, v] of Object.entries(q)) if (v < 0) throw new RangeError(`${k} cannot be negative`);
  const accountedQty = roundQty(q.receivedProcessedQty + q.processLossQty + q.scrapReturnedQty);
  return { unexplainedQty: roundQty(q.sentQty - accountedQty), accountedQty };
}

/** A challan can close only when every unit sent is explained (within an optional tolerance). */
export function canCloseChallan(q: ChallanQuantities, toleranceQty = 0): { allowed: boolean; reason?: string } {
  const { unexplainedQty } = challanBalance(q);
  if (Math.abs(unexplainedQty) <= toleranceQty) return { allowed: true };
  return {
    allowed: false,
    reason:
      unexplainedQty > 0
        ? `${unexplainedQty} still unexplained (at the vendor); receive, book loss or scrap before closing`
        : `${-unexplainedQty} more accounted for than was sent; correct the receipts`,
  };
}

/**
 * Last date by which goods sent on a challan must be returned.
 * ASSUMPTION: deadline = challan date + N years (same calendar day), inclusive.
 */
export function statutoryReturnDeadline(
  challanDate: string,
  kind: 'inputs' | 'capital_goods',
  limits: { inputsYears: number; capitalGoodsYears: number },
): string {
  return addYears(challanDate, kind === 'inputs' ? limits.inputsYears : limits.capitalGoodsYears);
}
