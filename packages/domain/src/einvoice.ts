/**
 * E-invoice pre-validation and payload builder (SPEC 10.2).
 * Payload shape follows the NIC e-invoice schema v1.1 (verify against the GSP's current spec).
 */
import { addDays, parseDateString, toIstDateString } from './dates';
import { splitGst, isInterState } from './gst';
import { mulQtyRate, paiseToDecimalString } from './money';
import { validateGstin, validateHsn } from './gstin';

// needs_verification: maximum document number length accepted by the IRP.
export const DEFAULT_EINVOICE_DOCNO_MAX_LENGTH = 16;
// needs_verification: IRN cancellation window in hours.
export const DEFAULT_EINVOICE_CANCEL_WINDOW_HOURS = 24;
// needs_verification: largest absolute round-off accepted (just under ₹1).
export const DEFAULT_EINVOICE_MAX_ROUND_OFF_PAISE = 99n;

export type EinvoiceDocType = 'INV' | 'CRN' | 'DBN';
export type EinvoiceSupplyType = 'B2B' | 'SEZWP' | 'SEZWOP' | 'EXPWP' | 'EXPWOP' | 'DEXP';

export interface EinvoiceParty {
  gstin: string;
  legalName: string;
  tradeName?: string;
  address1: string;
  address2?: string;
  location: string;
  pincode: string;
  stateCode: string;
  phone?: string;
  email?: string;
}

export interface EinvoiceBuyer extends EinvoiceParty {
  /** Place of supply state code (e.g. '27'; '96' for exports) */
  placeOfSupply: string;
}

export interface EinvoiceLine {
  description: string;
  isService: boolean;
  hsn: string;
  qty: number;
  unit: string;
  unitPricePaise: bigint;
  discountPaise?: bigint;
  gstRatePercent: number;
  cessRatePercent?: number;
  /** Taxable (assessable) value = qty × unit price − discount */
  assessablePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  cessPaise?: bigint;
  totalItemPaise: bigint;
}

export interface EinvoiceTotals {
  assessablePaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  igstPaise: bigint;
  cessPaise?: bigint;
  /** Document-level discount (after tax) */
  discountPaise?: bigint;
  otherChargesPaise?: bigint;
  roundOffPaise?: bigint;
  totalInvoicePaise: bigint;
}

export interface EinvoiceDoc {
  docType: EinvoiceDocType;
  docNo: string;
  /** 'YYYY-MM-DD' */
  docDate: string;
  supplyType: EinvoiceSupplyType;
  reverseCharge?: boolean;
  seller: EinvoiceParty;
  buyer: EinvoiceBuyer;
  lines: EinvoiceLine[];
  totals: EinvoiceTotals;
}

export interface EinvoiceValidationContext {
  /** Current instant (pass in; never read the clock) */
  now: Date;
  /** Document date may not be older than this many days (setting) */
  maxAgeDays: number;
  /** Minimum HSN length (setting; depends on turnover) */
  hsnMinLength: number;
  docNoMaxLength?: number;
  maxRoundOffPaise?: bigint;
}

export interface EinvoiceError {
  field: string;
  code: string;
  message: string;
}

const rs = (p: bigint): string => `₹${paiseToDecimalString(p)}`;

/** Synchronous pre-validation before calling the GSP. Returns plain-language errors (empty = OK). */
export function prevalidateInvoice(doc: EinvoiceDoc, ctx: EinvoiceValidationContext): EinvoiceError[] {
  const errors: EinvoiceError[] = [];
  const err = (field: string, code: string, message: string): void => {
    errors.push({ field, code, message });
  };

  // Seller and buyer GSTIN.
  const s = validateGstin(doc.seller.gstin);
  if (!s.valid) err('seller.gstin', 'SELLER_GSTIN_INVALID', `Seller GSTIN is not valid: ${s.reason}.`);
  else if (s.stateCode !== doc.seller.stateCode) {
    err('seller.stateCode', 'SELLER_STATE_MISMATCH', `Seller state code ${doc.seller.stateCode} does not match the GSTIN (${s.stateCode}).`);
  }
  const isExport = doc.supplyType.startsWith('EXP');
  if (isExport && doc.buyer.gstin.trim().toUpperCase() === 'URP') {
    // Unregistered overseas buyer is allowed for exports.
  } else {
    const b = validateGstin(doc.buyer.gstin);
    if (!b.valid) err('buyer.gstin', 'BUYER_GSTIN_INVALID', `Buyer GSTIN is not valid: ${b.reason}.`);
    else if (s.valid && b.valid && doc.buyer.gstin.trim().toUpperCase() === doc.seller.gstin.trim().toUpperCase()) {
      err('buyer.gstin', 'BUYER_SAME_AS_SELLER', 'Buyer GSTIN cannot be the same as the seller GSTIN.');
    }
  }

  // Place of supply.
  const pos = (doc.buyer.placeOfSupply ?? '').trim();
  if (!/^\d{2}$/.test(pos)) err('buyer.placeOfSupply', 'POS_INVALID', 'Place of supply must be a 2-digit state code.');

  // Document number.
  const maxLen = ctx.docNoMaxLength ?? DEFAULT_EINVOICE_DOCNO_MAX_LENGTH;
  if (!doc.docNo || doc.docNo.length > maxLen) {
    err('docNo', 'DOCNO_LENGTH', `Document number must be 1 to ${maxLen} characters long.`);
  } else if (!/^[A-Za-z0-9/-]+$/.test(doc.docNo)) {
    err('docNo', 'DOCNO_CHARS', 'Document number may only contain letters, digits, "/" and "-".');
  } else if (/^[0/-]/.test(doc.docNo)) {
    err('docNo', 'DOCNO_FIRST_CHAR', 'Document number cannot start with 0, "/" or "-".');
  }

  // Document date.
  try {
    parseDateString(doc.docDate);
    const today = toIstDateString(ctx.now);
    if (doc.docDate > today) err('docDate', 'DOCDATE_FUTURE', 'Document date cannot be in the future.');
    else if (doc.docDate < addDays(today, -ctx.maxAgeDays)) {
      err('docDate', 'DOCDATE_TOO_OLD', `Document date is older than the allowed ${ctx.maxAgeDays} days.`);
    }
  } catch {
    err('docDate', 'DOCDATE_INVALID', 'Document date is not a valid date (expected YYYY-MM-DD).');
  }

  // Lines: HSN, tax split and recomputation.
  if (doc.lines.length === 0) err('lines', 'NO_LINES', 'The document has no item lines.');
  const inter = /^\d{2}$/.test(pos) ? isInterState(doc.seller.stateCode, pos) || isExport : undefined;
  const sums = { ass: 0n, cgst: 0n, sgst: 0n, igst: 0n, cess: 0n, item: 0n };
  doc.lines.forEach((l, i) => {
    const f = (name: string): string => `lines[${i}].${name}`;
    const n = i + 1;
    const h = validateHsn(l.hsn, ctx.hsnMinLength);
    if (!h.valid) err(f('hsn'), 'HSN_INVALID', `Line ${n}: ${h.reason}.`);
    // ASSUMPTION: SAC (service) codes start with 99 and goods HSN codes do not; mismatch is an error.
    if (l.isService !== l.hsn.startsWith('99')) {
      err(f('isService'), 'HSN_SERVICE_FLAG', `Line ${n}: service codes (SAC) start with 99; check the HSN or the service flag.`);
    }
    const cess = l.cessPaise ?? 0n;
    if (inter !== undefined) {
      if (inter && (l.cgstPaise !== 0n || l.sgstPaise !== 0n)) {
        err(f('cgstPaise'), 'TAX_SPLIT_INTER', `Line ${n}: inter-state supply must carry IGST only, not CGST/SGST.`);
      }
      if (!inter && l.igstPaise !== 0n) {
        err(f('igstPaise'), 'TAX_SPLIT_INTRA', `Line ${n}: intra-state supply must carry CGST and SGST, not IGST.`);
      }
      if (!inter && l.cgstPaise !== l.sgstPaise) {
        err(f('sgstPaise'), 'TAX_SPLIT_UNEQUAL', `Line ${n}: CGST and SGST must be equal.`);
      }
    }
    const expectedAss = mulQtyRate(l.qty, l.unitPricePaise) - (l.discountPaise ?? 0n);
    if (expectedAss !== l.assessablePaise) {
      err(f('assessablePaise'), 'LINE_TAXABLE_MISMATCH', `Line ${n}: taxable value should be ${rs(expectedAss)} (qty × rate − discount), found ${rs(l.assessablePaise)}.`);
    }
    if (inter !== undefined) {
      const t = splitGst({
        taxablePaise: l.assessablePaise,
        ratePercent: l.gstRatePercent,
        supplierStateCode: '00',
        placeOfSupplyStateCode: inter ? '01' : '00',
        cessPercent: l.cessRatePercent,
      });
      const taxGiven = l.cgstPaise + l.sgstPaise + l.igstPaise;
      if (taxGiven !== t.cgst + t.sgst + t.igst) {
        err(f('tax'), 'LINE_TAX_MISMATCH', `Line ${n}: GST at ${l.gstRatePercent}% on ${rs(l.assessablePaise)} should be ${rs(t.cgst + t.sgst + t.igst)}, found ${rs(taxGiven)}.`);
      }
      if (l.cessRatePercent !== undefined && t.cess !== cess) {
        err(f('cessPaise'), 'LINE_CESS_MISMATCH', `Line ${n}: cess should be ${rs(t.cess)}, found ${rs(cess)}.`);
      }
    }
    const expectedItem = l.assessablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise + cess;
    if (expectedItem !== l.totalItemPaise) {
      err(f('totalItemPaise'), 'LINE_TOTAL_MISMATCH', `Line ${n}: item total should be ${rs(expectedItem)}, found ${rs(l.totalItemPaise)}.`);
    }
    sums.ass += l.assessablePaise;
    sums.cgst += l.cgstPaise;
    sums.sgst += l.sgstPaise;
    sums.igst += l.igstPaise;
    sums.cess += cess;
    sums.item += l.totalItemPaise;
  });

  // Document totals.
  const t = doc.totals;
  const check = (field: string, expected: bigint, given: bigint, label: string): void => {
    if (expected !== given) err(`totals.${field}`, 'DOC_TOTAL_MISMATCH', `${label} should be ${rs(expected)} (sum of lines), found ${rs(given)}.`);
  };
  check('assessablePaise', sums.ass, t.assessablePaise, 'Total taxable value');
  check('cgstPaise', sums.cgst, t.cgstPaise, 'Total CGST');
  check('sgstPaise', sums.sgst, t.sgstPaise, 'Total SGST');
  check('igstPaise', sums.igst, t.igstPaise, 'Total IGST');
  check('cessPaise', sums.cess, t.cessPaise ?? 0n, 'Total cess');
  const ro = t.roundOffPaise ?? 0n;
  const maxRo = ctx.maxRoundOffPaise ?? DEFAULT_EINVOICE_MAX_ROUND_OFF_PAISE;
  if (ro > maxRo || ro < -maxRo) {
    err('totals.roundOffPaise', 'ROUND_OFF_TOO_LARGE', `Round-off of ${rs(ro)} is larger than allowed (${rs(maxRo)}).`);
  }
  const expectedTotal = sums.item + (t.otherChargesPaise ?? 0n) - (t.discountPaise ?? 0n) + ro;
  if (expectedTotal !== t.totalInvoicePaise) {
    err('totals.totalInvoicePaise', 'DOC_TOTAL_MISMATCH', `Invoice total should be ${rs(expectedTotal)}, found ${rs(t.totalInvoicePaise)}.`);
  }
  return errors;
}

/** Rupee amount with 2 decimals as a JSON number, from paise. */
const amt = (p: bigint | undefined): number => Number(paiseToDecimalString(p ?? 0n));

function ddmmyyyy(date: string): string {
  const { year, month, day } = parseDateString(date);
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

function party(p: EinvoiceParty): Record<string, unknown> {
  return {
    Gstin: p.gstin.trim().toUpperCase(),
    LglNm: p.legalName,
    ...(p.tradeName ? { TrdNm: p.tradeName } : {}),
    Addr1: p.address1,
    ...(p.address2 ? { Addr2: p.address2 } : {}),
    Loc: p.location,
    Pin: Number(p.pincode),
    Stcd: p.stateCode,
    ...(p.phone ? { Ph: p.phone } : {}),
    ...(p.email ? { Em: p.email } : {}),
  };
}

/** Build the NIC e-invoice v1.1-shaped JSON. Run `prevalidateInvoice` first. */
export function buildEinvoicePayload(doc: EinvoiceDoc): Record<string, unknown> {
  return {
    Version: '1.1',
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: doc.supplyType,
      RegRev: doc.reverseCharge ? 'Y' : 'N',
      IgstOnIntra: 'N',
    },
    DocDtls: { Typ: doc.docType, No: doc.docNo, Dt: ddmmyyyy(doc.docDate) },
    SellerDtls: party(doc.seller),
    BuyerDtls: { ...party(doc.buyer), Pos: doc.buyer.placeOfSupply },
    ItemList: doc.lines.map((l, i) => ({
      SlNo: String(i + 1),
      PrdDesc: l.description,
      IsServc: l.isService ? 'Y' : 'N',
      HsnCd: l.hsn,
      Qty: l.qty,
      Unit: l.unit,
      UnitPrice: amt(l.unitPricePaise),
      TotAmt: amt(mulQtyRate(l.qty, l.unitPricePaise)),
      Discount: amt(l.discountPaise),
      AssAmt: amt(l.assessablePaise),
      GstRt: l.gstRatePercent,
      IgstAmt: amt(l.igstPaise),
      CgstAmt: amt(l.cgstPaise),
      SgstAmt: amt(l.sgstPaise),
      CesRt: l.cessRatePercent ?? 0,
      CesAmt: amt(l.cessPaise),
      TotItemVal: amt(l.totalItemPaise),
    })),
    ValDtls: {
      AssVal: amt(doc.totals.assessablePaise),
      CgstVal: amt(doc.totals.cgstPaise),
      SgstVal: amt(doc.totals.sgstPaise),
      IgstVal: amt(doc.totals.igstPaise),
      CesVal: amt(doc.totals.cessPaise),
      Discount: amt(doc.totals.discountPaise),
      OthChrg: amt(doc.totals.otherChargesPaise),
      RndOffAmt: amt(doc.totals.roundOffPaise),
      TotInvVal: amt(doc.totals.totalInvoicePaise),
    },
  };
}

/** IRN cancellation is allowed only within `windowHours` of the acknowledgement time. */
export function einvoiceCancelAllowed(ackDate: Date, now: Date, windowHours: number): boolean {
  const elapsed = now.getTime() - ackDate.getTime();
  return elapsed >= 0 && elapsed <= windowHours * 3_600_000;
}
