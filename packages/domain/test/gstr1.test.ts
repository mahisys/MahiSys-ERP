import { describe, expect, it } from 'vitest';
import { buildGstr1Json } from '../src/gstr1';

const line = (o: Partial<any> = {}) => ({ hsn: '848310', uqc: 'Nos', qty: 10, ratePercent: 18, taxablePaise: 100000n, igstPaise: 0n, cgstPaise: 9000n, sgstPaise: 9000n, ...o });

describe('GSTR-1 JSON', () => {
  it('groups B2B invoices by customer GSTIN and items by rate, in rupees', () => {
    const { json, warnings } = buildGstr1Json({
      gstin: '27AAACP1234A1Z5',
      period: '2026-11',
      docs: [
        { kind: 'invoice', docNo: 'INV-1', docDate: '2026-11-03', totalPaise: 118000n + 112000n, placeOfSupply: '27', customerGstin: '27BBBBB1111B1Z1', lines: [line(), line({ ratePercent: 12, cgstPaise: 6000n, sgstPaise: 6000n })] },
        { kind: 'invoice', docNo: 'INV-2', docDate: '2026-11-04', totalPaise: 118000n, placeOfSupply: '27', customerGstin: '27BBBBB1111B1Z1', lines: [line()] },
      ],
    });
    expect(warnings).toEqual([]);
    expect(json.fp).toBe('112026');
    const b2b = json.b2b as any[];
    expect(b2b).toHaveLength(1);
    expect(b2b[0].inv).toHaveLength(2);
    expect(b2b[0].inv[0]).toMatchObject({ inum: 'INV-1', idt: '03-11-2026', val: 2300, pos: '27', rchrg: 'N', inv_typ: 'R' });
    expect(b2b[0].inv[0].itms).toEqual([
      { num: 1, itm_det: { txval: 1000, rt: 12, iamt: 0, camt: 60, samt: 60, csamt: 0 } },
      { num: 2, itm_det: { txval: 1000, rt: 18, iamt: 0, camt: 90, samt: 90, csamt: 0 } },
    ]);
  });

  it('puts credit notes in cdnr and nets them out of the HSN summary', () => {
    const { json } = buildGstr1Json({
      gstin: '27AAACP1234A1Z5',
      period: '2026-11',
      docs: [
        { kind: 'invoice', docNo: 'INV-1', docDate: '2026-11-03', totalPaise: 118000n, placeOfSupply: '27', customerGstin: '27BBBBB1111B1Z1', lines: [line()] },
        { kind: 'credit_note', docNo: 'CRN-1', docDate: '2026-11-10', totalPaise: 11800n, placeOfSupply: '27', customerGstin: '27BBBBB1111B1Z1', lines: [line({ qty: 1, taxablePaise: 10000n, cgstPaise: 900n, sgstPaise: 900n })] },
      ],
    });
    expect((json.cdnr as any[])[0].nt[0]).toMatchObject({ ntty: 'C', nt_num: 'CRN-1', nt_dt: '10-11-2026', val: 118 });
    expect((json.hsn as any).data[0]).toMatchObject({ hsn_sc: '848310', uqc: 'NOS', qty: 9, txval: 900, camt: 81, samt: 81, val: 1062 });
  });

  it('aggregates unregistered buyers into b2cs and warns on large inter-state B2C', () => {
    const { json, warnings } = buildGstr1Json({
      gstin: '27AAACP1234A1Z5',
      period: '2026-11',
      docs: [{ kind: 'invoice', docNo: 'INV-9', docDate: '2026-11-03', totalPaise: 30000000n, placeOfSupply: '29', customerGstin: null, lines: [line({ taxablePaise: 25423700n, igstPaise: 4576300n, cgstPaise: 0n, sgstPaise: 0n })] }],
    });
    expect((json.b2cs as any[])[0]).toMatchObject({ sply_ty: 'INTER', pos: '29', typ: 'OE', rt: 18, txval: 254237, iamt: 45763 });
    expect(warnings[0]).toMatch(/b2cl/);
    expect(json.b2b).toBeUndefined();
  });
});
