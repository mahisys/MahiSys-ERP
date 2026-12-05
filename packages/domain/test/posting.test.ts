import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ACCOUNT_KEYS,
  PostingError,
  assertBalanced,
  buildVoucher,
  type AccountMap,
  type PostingEvent,
  type Voucher,
} from '../src';

const accounts: AccountMap = Object.fromEntries(DEFAULT_ACCOUNT_KEYS.map((k) => [k, `acc_${k}`]));
const src = { sourceType: 'test', sourceId: 'T-1' };

/** Compact view: [key, dr, cr] */
const view = (v: Voucher) => v.lines.map((l) => [l.accountKey, l.debitPaise, l.creditPaise]);
const post = (e: PostingEvent) => {
  const v = buildVoucher(e, accounts);
  assertBalanced(v.lines);
  return v;
};

describe('posting rules (SPEC 9.2)', () => {
  it('GRN accepted: Dr inventory / Cr GRNI', () => {
    const v = post({ ...src, type: 'grn_accepted', valuePaise: 100000n, costCentreId: 'CC1' });
    expect(v.voucherType).toBe('journal');
    expect(view(v)).toEqual([
      ['inventory_raw', 100000n, 0n],
      ['grni', 0n, 100000n],
    ]);
    expect(v.lines[0]).toMatchObject({ accountId: 'acc_inventory_raw', costCentreId: 'CC1', sourceType: 'test', sourceId: 'T-1' });
  });

  it('Vendor bill booked: Dr GRNI + GST input / Cr vendor', () => {
    const v = post({ ...src, type: 'vendor_bill_booked', vendorId: 'V1', grniPaise: 100000n, gst: { cgst: 9000n, sgst: 9000n } });
    expect(v.voucherType).toBe('purchase');
    expect(view(v)).toEqual([
      ['grni', 100000n, 0n],
      ['gst_input_cgst', 9000n, 0n],
      ['gst_input_sgst', 9000n, 0n],
      ['vendor_payable', 0n, 118000n],
    ]);
    expect(v.lines[3].partyId).toBe('V1');
  });

  it('Rate difference bill vs GRN: Dr PPV (or inventory) / Cr vendor; cheaper bill reverses', () => {
    const dearer = post({
      ...src,
      type: 'vendor_bill_booked',
      vendorId: 'V1',
      grniPaise: 100000n,
      gst: { igst: 18900n },
      rateDifferencePaise: 5000n,
    });
    expect(view(dearer)).toEqual([
      ['grni', 100000n, 0n],
      ['gst_input_igst', 18900n, 0n],
      ['purchase_price_variance', 5000n, 0n],
      ['vendor_payable', 0n, 123900n],
    ]);
    const cheaper = post({
      ...src,
      type: 'vendor_bill_booked',
      vendorId: 'V1',
      grniPaise: 100000n,
      gst: { igst: 17100n },
      rateDifferencePaise: -5000n,
      rateDifferenceTo: 'inventory_raw',
    });
    expect(view(cheaper)).toContainEqual(['inventory_raw', 0n, 5000n]);
    expect(view(cheaper)).toContainEqual(['vendor_payable', 0n, 112100n]);
  });

  it('TDS on vendor: Dr vendor / Cr TDS payable', () => {
    const v = post({ ...src, type: 'tds_on_vendor', vendorId: 'V1', tdsPaise: 2000n });
    expect(view(v)).toEqual([
      ['vendor_payable', 2000n, 0n],
      ['tds_payable', 0n, 2000n],
    ]);
  });

  it('Material issued: Dr WIP / Cr inventory', () => {
    expect(view(post({ ...src, type: 'material_issued', valuePaise: 41333n }))).toEqual([
      ['wip', 41333n, 0n],
      ['inventory_raw', 0n, 41333n],
    ]);
  });

  it('Production absorption: Dr WIP / Cr overhead absorbed', () => {
    expect(view(post({ ...src, type: 'production_absorption', machinePaise: 19425n, labourPaise: 3885n }))).toEqual([
      ['wip', 23310n, 0n],
      ['production_overhead_absorbed', 0n, 23310n],
    ]);
  });

  it('Job-work bill: Dr WIP (job work) + GST / Cr vendor', () => {
    const v = post({ ...src, type: 'jobwork_bill', vendorId: 'JW1', valuePaise: 212500n, gst: { cgst: 6375n, sgst: 6375n } });
    expect(v.voucherType).toBe('purchase');
    expect(view(v)).toEqual([
      ['wip_jobwork', 212500n, 0n],
      ['gst_input_cgst', 6375n, 0n],
      ['gst_input_sgst', 6375n, 0n],
      ['vendor_payable', 0n, 225250n],
    ]);
  });

  it('FG received: Dr FG inventory / Cr WIP', () => {
    expect(view(post({ ...src, type: 'fg_received', valuePaise: 500000n }))).toEqual([
      ['inventory_fg', 500000n, 0n],
      ['wip', 0n, 500000n],
    ]);
  });

  it('WO close variance: signed', () => {
    expect(view(post({ ...src, type: 'wo_close_variance', variancePaise: 1234n }))).toEqual([
      ['production_variance', 1234n, 0n],
      ['wip', 0n, 1234n],
    ]);
    expect(view(post({ ...src, type: 'wo_close_variance', variancePaise: -1234n }))).toEqual([
      ['production_variance', 0n, 1234n],
      ['wip', 1234n, 0n],
    ]);
  });

  it('Scrap booked: Dr scrap loss / Cr WIP', () => {
    expect(view(post({ ...src, type: 'scrap_booked', valuePaise: 999n }))).toEqual([
      ['scrap_loss', 999n, 0n],
      ['wip', 0n, 999n],
    ]);
  });

  it('Sales invoice: Dr customer / Cr sales + GST output (+ round-off)', () => {
    const v = post({
      ...src,
      type: 'sales_invoice',
      customerId: 'C1',
      taxablePaise: 61533n,
      gst: { cgst: 4803n, sgst: 4803n },
      roundOffPaise: -39n,
    });
    expect(v.voucherType).toBe('sales');
    expect(view(v)).toEqual([
      ['customer_receivable', 71100n, 0n],
      ['sales', 0n, 61533n],
      ['gst_output_cgst', 0n, 4803n],
      ['gst_output_sgst', 0n, 4803n],
      ['round_off', 39n, 0n],
    ]);
    expect(v.lines[0].partyId).toBe('C1');
  });

  it('COGS: Dr COGS / Cr FG inventory', () => {
    expect(view(post({ ...src, type: 'cogs', costPaise: 40000n }))).toEqual([
      ['cogs', 40000n, 0n],
      ['inventory_fg', 0n, 40000n],
    ]);
  });

  it('Sales return: Dr sales return + GST output / Cr customer, and reverses COGS', () => {
    const v = post({
      ...src,
      type: 'sales_return',
      customerId: 'C1',
      taxablePaise: 10000n,
      gst: { igst: 1800n },
      cogsReversalPaise: 7000n,
    });
    expect(v.voucherType).toBe('credit_note');
    expect(view(v)).toEqual([
      ['sales_return', 10000n, 0n],
      ['gst_output_igst', 1800n, 0n],
      ['customer_receivable', 0n, 11800n],
      ['inventory_fg', 7000n, 0n],
      ['cogs', 0n, 7000n],
    ]);
  });

  it('Purchase return: Dr vendor / Cr inventory + GST input', () => {
    const v = post({ ...src, type: 'purchase_return', vendorId: 'V1', valuePaise: 20000n, gst: { cgst: 1800n, sgst: 1800n } });
    expect(v.voucherType).toBe('debit_note');
    expect(view(v)).toEqual([
      ['vendor_payable', 23600n, 0n],
      ['inventory_raw', 0n, 20000n],
      ['gst_input_cgst', 0n, 1800n],
      ['gst_input_sgst', 0n, 1800n],
    ]);
  });

  it('Customer receipt: Dr bank + TDS receivable / Cr customer', () => {
    const v = post({ ...src, type: 'customer_receipt', customerId: 'C1', amountPaise: 98000n, tdsDeductedPaise: 2000n });
    expect(v.voucherType).toBe('receipt');
    expect(view(v)).toEqual([
      ['bank', 98000n, 0n],
      ['tds_receivable', 2000n, 0n],
      ['customer_receivable', 0n, 100000n],
    ]);
  });

  it('Vendor payment: Dr vendor / Cr bank', () => {
    const v = post({ ...src, type: 'vendor_payment', vendorId: 'V1', amountPaise: 116000n });
    expect(v.voucherType).toBe('payment');
    expect(view(v)).toEqual([
      ['vendor_payable', 116000n, 0n],
      ['bank', 0n, 116000n],
    ]);
  });

  it('Stock adjustment: gain and loss', () => {
    expect(view(post({ ...src, type: 'stock_adjustment', valuePaise: 500n }))).toEqual([
      ['inventory_raw', 500n, 0n],
      ['stock_adjustment', 0n, 500n],
    ]);
    expect(view(post({ ...src, type: 'stock_adjustment', valuePaise: -500n, inventoryKey: 'inventory_fg' }))).toEqual([
      ['inventory_fg', 0n, 500n],
      ['stock_adjustment', 500n, 0n],
    ]);
  });

  it('Inter-state stock transfer between GSTINs: sale and purchase with tax', () => {
    const v = post({
      ...src,
      type: 'interstate_stock_transfer',
      taxablePaise: 100000n,
      gst: { igst: 18000n },
      costPaise: 90000n,
      fromUnitId: 'MH',
      toUnitId: 'KA',
    });
    expect(view(v)).toEqual([
      ['inter_unit_receivable', 118000n, 0n],
      ['stock_transfer_sales', 0n, 100000n],
      ['gst_output_igst', 0n, 18000n],
      ['stock_transfer_cost', 90000n, 0n],
      ['inventory_fg', 0n, 90000n],
      ['inventory_raw', 100000n, 0n],
      ['gst_input_igst', 18000n, 0n],
      ['inter_unit_payable', 0n, 118000n],
    ]);
  });
});

describe('posting guards', () => {
  it('throws when an account is not mapped', () => {
    expect(() => buildVoucher({ ...src, type: 'cogs', costPaise: 1n }, { cogs: 'x' })).toThrow(/inventory_fg/);
  });
  it('throws when nothing to post', () => {
    expect(() => buildVoucher({ ...src, type: 'wo_close_variance', variancePaise: 0n }, accounts)).toThrow(PostingError);
  });
  it('rejects negative amounts on unsigned events', () => {
    expect(() => buildVoucher({ ...src, type: 'grn_accepted', valuePaise: -1n }, accounts)).toThrow(PostingError);
    expect(() =>
      buildVoucher({ ...src, type: 'sales_invoice', customerId: 'C', taxablePaise: 1n, gst: { cgst: -1n } }, accounts),
    ).toThrow(PostingError);
  });
  it('assertBalanced catches bad vouchers', () => {
    expect(() => assertBalanced([])).toThrow();
    expect(() => assertBalanced([{ debitPaise: 1n, creditPaise: 0n }])).toThrow(/not balanced/);
    expect(() => assertBalanced([{ debitPaise: 1n, creditPaise: 1n }])).toThrow(/both/);
    expect(() => assertBalanced([{ debitPaise: -1n, creditPaise: 0n }, { debitPaise: 0n, creditPaise: -1n }])).toThrow(/negative/);
    expect(() => assertBalanced([{ debitPaise: 5n, creditPaise: 0n }, { debitPaise: 0n, creditPaise: 5n }])).not.toThrow();
  });
});
