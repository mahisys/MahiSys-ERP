/**
 * GST split and invoice totals.
 *
 * Rounding: each tax head is computed on its own with half-up rounding to the paisa
 * (`pct`). For intra-state supply CGST and SGST are each taxable × (rate/2)%, so they
 * are always equal. Tax is computed per line and then summed.
 */
import { mulQtyRate, pct, roundHalfUp } from './money';

export interface GstSplitInput {
  taxablePaise: bigint;
  /** Total GST rate in percent, e.g. 18 or 0.25 */
  ratePercent: number;
  supplierStateCode: string;
  placeOfSupplyStateCode: string;
  cessPercent?: number;
}

export interface GstSplit {
  cgst: bigint;
  sgst: bigint;
  igst: bigint;
  cess: bigint;
  /** Total tax = cgst + sgst + igst + cess (excludes the taxable value). */
  total: bigint;
  interState: boolean;
}

/** True when supplier state and place of supply differ (IGST applies). */
export function isInterState(supplierStateCode: string, placeOfSupplyStateCode: string): boolean {
  // ASSUMPTION: SEZ supplies and exports (which attract IGST even within a state) are not detected here;
  // callers pass a different place-of-supply code (e.g. '96' for exports) to force IGST.
  return supplierStateCode.trim() !== placeOfSupplyStateCode.trim();
}

export function splitGst(input: GstSplitInput): GstSplit {
  const { taxablePaise, ratePercent } = input;
  if (ratePercent < 0) throw new RangeError('GST rate cannot be negative');
  const interState = isInterState(input.supplierStateCode, input.placeOfSupplyStateCode);
  let cgst = 0n;
  let sgst = 0n;
  let igst = 0n;
  if (interState) {
    igst = pct(taxablePaise, ratePercent);
  } else {
    // Half rate each, each half rounded on its own (rate/2 keeps ≤ 4 decimals for real GST rates).
    cgst = pct(taxablePaise, ratePercent / 2);
    sgst = cgst;
  }
  const cess = input.cessPercent ? pct(taxablePaise, input.cessPercent) : 0n;
  return { cgst, sgst, igst, cess, total: cgst + sgst + igst + cess, interState };
}

export interface InvoiceLineInput {
  qty: number;
  /** Rate per unit in paise */
  ratePaise: bigint;
  /** Discount on the line in paise (absolute amount) */
  discountPaise?: bigint;
  gstPercent: number;
  cessPercent?: number;
}

export interface InvoiceContext {
  supplierStateCode: string;
  placeOfSupplyStateCode: string;
  /** Round the grand total to the nearest rupee (half-up) and report the difference as round-off. */
  roundOffToRupee: boolean;
}

export interface InvoiceLineResult {
  /** qty × rate, half-up to the paisa */
  grossPaise: bigint;
  discountPaise: bigint;
  taxablePaise: bigint;
  cgst: bigint;
  sgst: bigint;
  igst: bigint;
  cess: bigint;
  taxPaise: bigint;
  lineTotalPaise: bigint;
}

export interface InvoiceTotals {
  lines: InvoiceLineResult[];
  interState: boolean;
  grossPaise: bigint;
  discountPaise: bigint;
  taxablePaise: bigint;
  cgst: bigint;
  sgst: bigint;
  igst: bigint;
  cess: bigint;
  taxPaise: bigint;
  /** taxable + tax before round-off */
  totalBeforeRoundOffPaise: bigint;
  /** Signed: grandTotal − totalBeforeRoundOff */
  roundOffPaise: bigint;
  grandTotalPaise: bigint;
}

export function computeInvoiceLine(line: InvoiceLineInput, ctx: Omit<InvoiceContext, 'roundOffToRupee'>): InvoiceLineResult {
  const grossPaise = mulQtyRate(line.qty, line.ratePaise);
  const discountPaise = line.discountPaise ?? 0n;
  if (discountPaise < 0n) throw new RangeError('Discount cannot be negative');
  const taxablePaise = grossPaise - discountPaise;
  if (taxablePaise < 0n) throw new RangeError('Discount exceeds line value');
  const t = splitGst({
    taxablePaise,
    ratePercent: line.gstPercent,
    supplierStateCode: ctx.supplierStateCode,
    placeOfSupplyStateCode: ctx.placeOfSupplyStateCode,
    cessPercent: line.cessPercent,
  });
  return {
    grossPaise,
    discountPaise,
    taxablePaise,
    cgst: t.cgst,
    sgst: t.sgst,
    igst: t.igst,
    cess: t.cess,
    taxPaise: t.total,
    lineTotalPaise: taxablePaise + t.total,
  };
}

/**
 * Compute line-wise taxable value and tax, document totals, round-off and grand total.
 * ASSUMPTION: tax is computed per line and summed (not recomputed on the document's
 * aggregate taxable value per rate), matching the e-invoice item-level schema.
 */
export function computeInvoiceTotals(lines: InvoiceLineInput[], ctx: InvoiceContext): InvoiceTotals {
  const results = lines.map((l) => computeInvoiceLine(l, ctx));
  const sum = (f: (r: InvoiceLineResult) => bigint): bigint => results.reduce((a, r) => a + f(r), 0n);
  const taxablePaise = sum((r) => r.taxablePaise);
  const taxPaise = sum((r) => r.taxPaise);
  const totalBeforeRoundOffPaise = taxablePaise + taxPaise;
  const grandTotalPaise = ctx.roundOffToRupee
    ? roundHalfUp(totalBeforeRoundOffPaise, 100n) * 100n
    : totalBeforeRoundOffPaise;
  return {
    lines: results,
    interState: isInterState(ctx.supplierStateCode, ctx.placeOfSupplyStateCode),
    grossPaise: sum((r) => r.grossPaise),
    discountPaise: sum((r) => r.discountPaise),
    taxablePaise,
    cgst: sum((r) => r.cgst),
    sgst: sum((r) => r.sgst),
    igst: sum((r) => r.igst),
    cess: sum((r) => r.cess),
    taxPaise,
    totalBeforeRoundOffPaise,
    roundOffPaise: grandTotalPaise - totalBeforeRoundOffPaise,
    grandTotalPaise,
  };
}
