import { describe, expect, it } from 'vitest';
import {
  buildEinvoicePayload,
  computeGstinChecksum,
  computeInvoiceTotals,
  einvoiceCancelAllowed,
  istDateTime,
  prevalidateInvoice,
  type EinvoiceDoc,
  type EinvoiceValidationContext,
} from '../src';

const SELLER = '27AAPFU0939F1ZV';
const BUYER = '29ABCDE1234F1Z' + computeGstinChecksum('29ABCDE1234F1Z');
const BUYER_MH = '27AAACX1234X1Z' + computeGstinChecksum('27AAACX1234X1Z');

function makeDoc(pos = '29'): EinvoiceDoc {
  const inputs = [
    { qty: 3, ratePaise: 12345n, gstPercent: 18 },
    { qty: 2.5, ratePaise: 9999n, discountPaise: 500n, gstPercent: 12 },
  ];
  const t = computeInvoiceTotals(inputs, { supplierStateCode: '27', placeOfSupplyStateCode: pos, roundOffToRupee: true });
  return {
    docType: 'INV',
    docNo: 'INV/26-27/00127',
    docDate: '2026-12-01',
    supplyType: 'B2B',
    seller: { gstin: SELLER, legalName: 'Seller Pvt Ltd', address1: 'Plot 1, MIDC', location: 'Pune', pincode: '411026', stateCode: '27' },
    buyer: {
      gstin: pos === '29' ? BUYER : BUYER_MH,
      legalName: 'Buyer Ltd',
      address1: 'Peenya',
      location: 'Bengaluru',
      pincode: '560058',
      stateCode: pos,
      placeOfSupply: pos,
    },
    lines: inputs.map((l, i) => ({
      description: `Item ${i + 1}`,
      isService: false,
      hsn: '73181500',
      qty: l.qty,
      unit: 'NOS',
      unitPricePaise: l.ratePaise,
      discountPaise: l.discountPaise,
      gstRatePercent: l.gstPercent,
      assessablePaise: t.lines[i].taxablePaise,
      cgstPaise: t.lines[i].cgst,
      sgstPaise: t.lines[i].sgst,
      igstPaise: t.lines[i].igst,
      totalItemPaise: t.lines[i].lineTotalPaise,
    })),
    totals: {
      assessablePaise: t.taxablePaise,
      cgstPaise: t.cgst,
      sgstPaise: t.sgst,
      igstPaise: t.igst,
      roundOffPaise: t.roundOffPaise,
      totalInvoicePaise: t.grandTotalPaise,
    },
  };
}

const ctx: EinvoiceValidationContext = { now: istDateTime('2026-12-01', 15), maxAgeDays: 30, hsnMinLength: 6 };
const codes = (doc: EinvoiceDoc, c = ctx) => prevalidateInvoice(doc, c).map((e) => e.code);

describe('prevalidateInvoice', () => {
  it('passes a correct inter-state invoice', () => {
    expect(prevalidateInvoice(makeDoc(), ctx)).toEqual([]);
  });
  it('passes a correct intra-state invoice', () => {
    const doc = makeDoc('27');
    expect(prevalidateInvoice(doc, ctx)).toEqual([]);
  });
  it('reports GSTIN problems in plain language', () => {
    const doc = makeDoc();
    doc.seller.gstin = '27AAPFU0939F1ZA';
    doc.buyer.gstin = 'XYZ';
    const errs = prevalidateInvoice(doc, ctx);
    expect(errs.map((e) => e.field)).toEqual(['seller.gstin', 'buyer.gstin']);
    expect(errs[0].message).toMatch(/check character/);
    const same = makeDoc();
    same.buyer.gstin = SELLER;
    expect(codes(same)).toContain('BUYER_SAME_AS_SELLER');
    const st = makeDoc();
    st.seller.stateCode = '24';
    expect(codes(st)).toContain('SELLER_STATE_MISMATCH');
  });
  it('allows URP buyer for exports only', () => {
    const doc = makeDoc();
    doc.buyer.gstin = 'URP';
    expect(codes(doc)).toContain('BUYER_GSTIN_INVALID');
    doc.supplyType = 'EXPWOP';
    expect(codes(doc)).not.toContain('BUYER_GSTIN_INVALID');
  });
  it('checks place of supply and HSN', () => {
    const doc = makeDoc();
    doc.buyer.placeOfSupply = '9';
    doc.lines[0].hsn = '7318';
    expect(codes(doc)).toEqual(expect.arrayContaining(['POS_INVALID', 'HSN_INVALID']));
    expect(codes(makeDoc(), { ...ctx, hsnMinLength: 8 })).toEqual([]);
    const svc = makeDoc();
    svc.lines[0].isService = true;
    expect(codes(svc)).toContain('HSN_SERVICE_FLAG');
  });
  it('checks the tax split', () => {
    const doc = makeDoc(); // inter-state but carry CGST/SGST
    doc.lines[0].cgstPaise = doc.lines[0].igstPaise / 2n;
    doc.lines[0].sgstPaise = doc.lines[0].igstPaise / 2n;
    doc.lines[0].igstPaise = 0n;
    expect(codes(doc)).toContain('TAX_SPLIT_INTER');
    const intra = makeDoc('27');
    intra.lines[1].igstPaise = 10n;
    intra.lines[1].sgstPaise -= 1n;
    expect(codes(intra)).toEqual(expect.arrayContaining(['TAX_SPLIT_INTRA', 'TAX_SPLIT_UNEQUAL']));
  });
  it('recomputes line and document totals', () => {
    const doc = makeDoc();
    doc.lines[0].assessablePaise += 1n;
    const errs = prevalidateInvoice(doc, ctx);
    expect(errs.map((e) => e.code)).toEqual(
      expect.arrayContaining(['LINE_TAXABLE_MISMATCH', 'LINE_TOTAL_MISMATCH', 'DOC_TOTAL_MISMATCH']),
    );
    expect(errs.find((e) => e.code === 'LINE_TAXABLE_MISMATCH')!.message).toBe(
      'Line 1: taxable value should be ₹370.35 (qty × rate − discount), found ₹370.36.',
    );
    const tax = makeDoc();
    tax.lines[1].igstPaise += 1n;
    tax.lines[1].totalItemPaise += 1n;
    tax.totals.igstPaise += 1n;
    tax.totals.totalInvoicePaise += 1n;
    expect(codes(tax)).toEqual(['LINE_TAX_MISMATCH']);
    const ro = makeDoc();
    ro.totals.roundOffPaise = 150n;
    ro.totals.totalInvoicePaise += 189n;
    expect(codes(ro)).toEqual(['ROUND_OFF_TOO_LARGE']);
  });
  it('checks the document number format', () => {
    const bad = (no: string) => {
      const d = makeDoc();
      d.docNo = no;
      return codes(d);
    };
    expect(bad('INV/26-27/0000127')).toEqual(['DOCNO_LENGTH']); // 17 chars
    expect(bad('INV 127')).toEqual(['DOCNO_CHARS']);
    expect(bad('0127')).toEqual(['DOCNO_FIRST_CHAR']);
    expect(bad('/127')).toEqual(['DOCNO_FIRST_CHAR']);
    expect(bad('-127')).toEqual(['DOCNO_FIRST_CHAR']);
    expect(bad('')).toEqual(['DOCNO_LENGTH']);
    expect(bad('A-1/2')).toEqual([]);
  });
  it('checks the document date window', () => {
    const d = makeDoc();
    d.docDate = '2026-12-02';
    expect(codes(d)).toEqual(['DOCDATE_FUTURE']);
    d.docDate = '2026-11-01';
    expect(codes(d)).toEqual([]); // exactly 30 days
    d.docDate = '2026-10-31';
    expect(codes(d)).toEqual(['DOCDATE_TOO_OLD']);
    d.docDate = '2026-13-01';
    expect(codes(d)).toEqual(['DOCDATE_INVALID']);
  });
});

describe('buildEinvoicePayload', () => {
  it('produces NIC v1.1-shaped JSON with rupee amounts', () => {
    const p = buildEinvoicePayload(makeDoc()) as any;
    expect(p.Version).toBe('1.1');
    expect(p.TranDtls).toEqual({ TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' });
    expect(p.DocDtls).toEqual({ Typ: 'INV', No: 'INV/26-27/00127', Dt: '01/12/2026' });
    expect(p.SellerDtls).toMatchObject({ Gstin: SELLER, LglNm: 'Seller Pvt Ltd', Pin: 411026, Stcd: '27' });
    expect(p.BuyerDtls).toMatchObject({ Gstin: BUYER, Pos: '29', Stcd: '29' });
    expect(p.ItemList[1]).toEqual({
      SlNo: '2',
      PrdDesc: 'Item 2',
      IsServc: 'N',
      HsnCd: '73181500',
      Qty: 2.5,
      Unit: 'NOS',
      UnitPrice: 99.99,
      TotAmt: 249.98,
      Discount: 5,
      AssAmt: 244.98,
      GstRt: 12,
      IgstAmt: 29.4,
      CgstAmt: 0,
      SgstAmt: 0,
      CesRt: 0,
      CesAmt: 0,
      TotItemVal: 274.38,
    });
    expect(p.ValDtls).toEqual({
      AssVal: 615.33,
      CgstVal: 0,
      SgstVal: 0,
      IgstVal: 96.06,
      CesVal: 0,
      Discount: 0,
      OthChrg: 0,
      RndOffAmt: -0.39,
      TotInvVal: 711,
    });
  });
});

describe('einvoiceCancelAllowed', () => {
  it('allows cancellation only within the window', () => {
    const ack = istDateTime('2026-12-01', 10);
    expect(einvoiceCancelAllowed(ack, istDateTime('2026-12-02', 10), 24)).toBe(true);
    expect(einvoiceCancelAllowed(ack, new Date(istDateTime('2026-12-02', 10).getTime() + 1), 24)).toBe(false);
    expect(einvoiceCancelAllowed(ack, istDateTime('2026-12-01', 9), 24)).toBe(false);
  });
});
