/**
 * Credit / debit note preview: the same GST arithmetic the server uses (@mahisys/domain),
 * so the totals on screen match what is posted. The server stays authoritative.
 */
import { computeInvoiceTotals, rupeesToPaise } from '@mahisys/domain';

export interface NoteLineInput { qty: number; ratePaise: bigint; gstPercent: number }

export interface NotePreview {
  lines: { taxablePaise: bigint; taxPaise: bigint }[];
  taxablePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  roundOffPaise: bigint;
  totalPaise: bigint;
}

/** Credit notes round to the rupee like invoices; debit notes keep paise (vendor's figures). */
export function previewNote(lines: NoteLineInput[], opts: { interState: boolean; roundToRupee: boolean; supplierState?: string; placeOfSupply?: string }): NotePreview {
  const used = lines.filter((l) => l.qty > 0);
  if (!used.length) return { lines: lines.map(() => ({ taxablePaise: 0n, taxPaise: 0n })), taxablePaise: 0n, cgstPaise: 0n, sgstPaise: 0n, igstPaise: 0n, roundOffPaise: 0n, totalPaise: 0n };
  const supplier = opts.supplierState ?? '27';
  const pos = opts.placeOfSupply ?? (opts.interState ? (supplier === '29' ? '27' : '29') : supplier);
  const t = computeInvoiceTotals(used, { supplierStateCode: supplier, placeOfSupplyStateCode: pos, roundOffToRupee: opts.roundToRupee });
  let k = 0;
  return {
    lines: lines.map((l) => (l.qty > 0 ? (({ taxablePaise, taxPaise }) => ({ taxablePaise, taxPaise }))(t.lines[k++]) : { taxablePaise: 0n, taxPaise: 0n })),
    taxablePaise: t.taxablePaise,
    cgstPaise: t.cgst,
    sgstPaise: t.sgst,
    igstPaise: t.igst,
    roundOffPaise: t.roundOffPaise,
    totalPaise: t.grandTotalPaise,
  };
}

/** Parse a quantity typed by the user; NaN-safe, never negative, 4 dp. */
export function parseQty(s: string): number {
  const n = Number(s.replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : 0;
}

/** Parse an optional rupee rate override; null when blank or invalid. */
export function parseRate(s: string): bigint | null {
  if (!s.trim()) return null;
  try {
    const p = rupeesToPaise(s.replace(/,/g, '').trim());
    return p > 0n ? p : null;
  } catch {
    return null;
  }
}
