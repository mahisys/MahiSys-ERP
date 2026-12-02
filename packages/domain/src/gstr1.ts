/**
 * GSTR-1 in the GST portal offline-tool JSON shape (b2b, b2cs, cdnr, hsn).
 * Amounts are rupees with 2 decimals; dates dd-mm-yyyy; fp is MMYYYY.
 * ASSUMPTION: field names follow the GSTN offline tool schema as published; verify against the current
 * schema version before upload (needs_verification). Only regular (inv_typ R) supplies are modelled.
 */
export interface Gstr1Line {
  hsn: string;
  description?: string;
  uqc: string;
  qty: number;
  ratePercent: number;
  taxablePaise: bigint;
  igstPaise: bigint;
  cgstPaise: bigint;
  sgstPaise: bigint;
  cessPaise?: bigint;
}

export interface Gstr1Doc {
  kind: 'invoice' | 'credit_note' | 'debit_note';
  docNo: string;
  docDate: string; // YYYY-MM-DD (IST)
  totalPaise: bigint;
  placeOfSupply: string; // two-digit state code
  customerGstin?: string | null;
  reverseCharge?: boolean;
  lines: Gstr1Line[];
}

const rupees = (p: bigint): number => Number(p) / 100;
const dmy = (iso: string): string => {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
};
const uqcCode = (u: string): string => {
  const map: Record<string, string> = { nos: 'NOS', no: 'NOS', pcs: 'PCS', kg: 'KGS', kgs: 'KGS', mtr: 'MTR', m: 'MTR', ltr: 'LTR', l: 'LTR', set: 'SET', box: 'BOX' };
  return map[u.trim().toLowerCase()] ?? 'OTH';
};

function itemsByRate(lines: Gstr1Line[]) {
  const byRate = new Map<number, { txval: bigint; iamt: bigint; camt: bigint; samt: bigint; csamt: bigint }>();
  for (const l of lines) {
    const r = byRate.get(l.ratePercent) ?? { txval: 0n, iamt: 0n, camt: 0n, samt: 0n, csamt: 0n };
    r.txval += l.taxablePaise;
    r.iamt += l.igstPaise;
    r.camt += l.cgstPaise;
    r.samt += l.sgstPaise;
    r.csamt += l.cessPaise ?? 0n;
    byRate.set(l.ratePercent, r);
  }
  return [...byRate.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rt, v], i) => ({
      num: i + 1,
      itm_det: { txval: rupees(v.txval), rt, iamt: rupees(v.iamt), camt: rupees(v.camt), samt: rupees(v.samt), csamt: rupees(v.csamt) },
    }));
}

export function buildGstr1Json(p: { gstin: string; period: string /* YYYY-MM */; docs: Gstr1Doc[] }) {
  const [y, m] = p.period.split('-');
  const fp = `${m}${y}`;
  const supplierState = p.gstin.slice(0, 2);
  const b2b = new Map<string, any[]>();
  const cdnr = new Map<string, any[]>();
  const b2cs = new Map<string, { sply_ty: string; pos: string; typ: string; rt: number; txval: bigint; iamt: bigint; camt: bigint; samt: bigint; csamt: bigint }>();
  const hsn = new Map<string, { hsn_sc: string; desc: string; uqc: string; qty: number; val: bigint; txval: bigint; iamt: bigint; camt: bigint; samt: bigint; csamt: bigint }>();
  const warnings: string[] = [];

  for (const doc of p.docs) {
    const sign = doc.kind === 'credit_note' ? -1n : 1n;
    for (const l of doc.lines) {
      const k = `${l.hsn}|${uqcCode(l.uqc)}`;
      const h = hsn.get(k) ?? { hsn_sc: l.hsn, desc: l.description ?? '', uqc: uqcCode(l.uqc), qty: 0, val: 0n, txval: 0n, iamt: 0n, camt: 0n, samt: 0n, csamt: 0n };
      const tax = l.igstPaise + l.cgstPaise + l.sgstPaise + (l.cessPaise ?? 0n);
      h.qty += Number(sign) * l.qty;
      h.val += sign * (l.taxablePaise + tax);
      h.txval += sign * l.taxablePaise;
      h.iamt += sign * l.igstPaise;
      h.camt += sign * l.cgstPaise;
      h.samt += sign * l.sgstPaise;
      h.csamt += sign * (l.cessPaise ?? 0n);
      hsn.set(k, h);
    }

    if (!doc.customerGstin) {
      if (doc.kind !== 'invoice') {
        warnings.push(`${doc.docNo}: note to an unregistered customer is not exported (report under cdnur manually)`);
        continue;
      }
      const inter = doc.placeOfSupply !== supplierState;
      if (inter && doc.totalPaise > 25000000n) warnings.push(`${doc.docNo}: inter-state B2C invoice above ₹2.5 lakh belongs in b2cl; exported under b2cs`);
      for (const l of doc.lines) {
        const k = `${doc.placeOfSupply}|${l.ratePercent}`;
        const r = b2cs.get(k) ?? { sply_ty: inter ? 'INTER' : 'INTRA', pos: doc.placeOfSupply, typ: 'OE', rt: l.ratePercent, txval: 0n, iamt: 0n, camt: 0n, samt: 0n, csamt: 0n };
        r.txval += l.taxablePaise;
        r.iamt += l.igstPaise;
        r.camt += l.cgstPaise;
        r.samt += l.sgstPaise;
        r.csamt += l.cessPaise ?? 0n;
        b2cs.set(k, r);
      }
      continue;
    }

    const common = { val: rupees(doc.totalPaise), pos: doc.placeOfSupply, rchrg: doc.reverseCharge ? 'Y' : 'N', inv_typ: 'R', itms: itemsByRate(doc.lines) };
    if (doc.kind === 'invoice') {
      const list = b2b.get(doc.customerGstin) ?? [];
      list.push({ inum: doc.docNo, idt: dmy(doc.docDate), ...common });
      b2b.set(doc.customerGstin, list);
    } else {
      const list = cdnr.get(doc.customerGstin) ?? [];
      list.push({ ntty: doc.kind === 'credit_note' ? 'C' : 'D', nt_num: doc.docNo, nt_dt: dmy(doc.docDate), ...common });
      cdnr.set(doc.customerGstin, list);
    }
  }

  const out: Record<string, unknown> = { gstin: p.gstin, fp };
  if (b2b.size) out.b2b = [...b2b.entries()].map(([ctin, inv]) => ({ ctin, inv }));
  if (b2cs.size)
    out.b2cs = [...b2cs.values()].map((r) => ({ sply_ty: r.sply_ty, pos: r.pos, typ: r.typ, rt: r.rt, txval: rupees(r.txval), iamt: rupees(r.iamt), camt: rupees(r.camt), samt: rupees(r.samt), csamt: rupees(r.csamt) }));
  if (cdnr.size) out.cdnr = [...cdnr.entries()].map(([ctin, nt]) => ({ ctin, nt }));
  if (hsn.size)
    out.hsn = {
      data: [...hsn.values()].map((h, i) => ({ num: i + 1, hsn_sc: h.hsn_sc, desc: h.desc, uqc: h.uqc, qty: Math.round(h.qty * 1000) / 1000, val: rupees(h.val), txval: rupees(h.txval), iamt: rupees(h.iamt), camt: rupees(h.camt), samt: rupees(h.samt), csamt: rupees(h.csamt) })),
    };
  return { json: out, warnings };
}
