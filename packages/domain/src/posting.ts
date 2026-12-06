/**
 * Posting rules (SPEC 9.2). Maps a business event to a balanced voucher.
 *
 * Perpetual inventory. Logical account keys are mapped to real ledger ids by an
 * `AccountMap` (from `posting_rule` rows: per item category, tax type and plant).
 * Zero-value lines are dropped. Signed events (variance, stock adjustment, rate
 * difference, round-off) flip debit/credit by sign so no line is ever negative.
 */

export const DEFAULT_ACCOUNT_KEYS = [
  'inventory_raw',
  'inventory_bought_out',
  'inventory_fg',
  'inventory_scrap',
  'wip',
  'wip_jobwork',
  'grni',
  'gst_input_cgst',
  'gst_input_sgst',
  'gst_input_igst',
  'gst_input_cess',
  'gst_output_cgst',
  'gst_output_sgst',
  'gst_output_igst',
  'gst_output_cess',
  'vendor_payable',
  'customer_receivable',
  'tds_payable',
  'tds_receivable',
  'purchase_price_variance',
  'production_overhead_absorbed',
  'production_variance',
  'scrap_loss',
  'sales',
  'sales_return',
  'cogs',
  'bank',
  'stock_adjustment',
  'round_off',
  'stock_transfer_sales',
  'stock_transfer_cost',
  'inter_unit_receivable',
  'inter_unit_payable',
] as const;

export type AccountKey = (typeof DEFAULT_ACCOUNT_KEYS)[number];

/** Logical key → ledger account id. Only keys actually used by an event must be present. */
export type AccountMap = Partial<Record<AccountKey, string>>;

export type VoucherType =
  | 'journal'
  | 'sales'
  | 'purchase'
  | 'receipt'
  | 'payment'
  | 'contra'
  | 'debit_note'
  | 'credit_note';

export type InventoryKey = 'inventory_raw' | 'inventory_bought_out' | 'inventory_fg' | 'inventory_scrap';

export interface GstParts {
  cgst?: bigint;
  sgst?: bigint;
  igst?: bigint;
  cess?: bigint;
}

interface EventBase {
  sourceType: string;
  sourceId: string;
  costCentreId?: string;
}

export type PostingEvent =
  | (EventBase & { type: 'grn_accepted'; valuePaise: bigint; inventoryKey?: InventoryKey })
  | (EventBase & {
      type: 'vendor_bill_booked';
      vendorId: string;
      /** GRN value being cleared from GRNI */
      grniPaise: bigint;
      gst: GstParts;
      /** Signed: bill value − GRN value (positive when the bill is dearer) */
      rateDifferencePaise?: bigint;
      /** Where the rate difference goes (setting): variance account or inventory if stock still on hand */
      rateDifferenceTo?: 'purchase_price_variance' | InventoryKey;
    })
  | (EventBase & { type: 'tds_on_vendor'; vendorId: string; tdsPaise: bigint })
  | (EventBase & { type: 'material_issued'; valuePaise: bigint; inventoryKey?: InventoryKey })
  | (EventBase & { type: 'production_absorption'; machinePaise: bigint; labourPaise: bigint })
  | (EventBase & { type: 'jobwork_bill'; vendorId: string; valuePaise: bigint; gst: GstParts })
  | (EventBase & { type: 'fg_received'; valuePaise: bigint })
  | (EventBase & {
      type: 'wo_close_variance';
      /** Signed: positive = WIP balance left over (unfavourable), negative = favourable */
      variancePaise: bigint;
    })
  | (EventBase & { type: 'scrap_booked'; valuePaise: bigint })
  | (EventBase & {
      type: 'sales_invoice';
      customerId: string;
      taxablePaise: bigint;
      gst: GstParts;
      /** Signed round-off added to the invoice total */
      roundOffPaise?: bigint;
    })
  | (EventBase & { type: 'cogs'; costPaise: bigint })
  | (EventBase & {
      type: 'sales_return';
      customerId: string;
      taxablePaise: bigint;
      gst: GstParts;
      roundOffPaise?: bigint;
      /** Cost of goods coming back into stock (reverses COGS) */
      cogsReversalPaise?: bigint;
    })
  | (EventBase & {
      type: 'purchase_return';
      vendorId: string;
      valuePaise: bigint;
      gst: GstParts;
      inventoryKey?: InventoryKey;
    })
  | (EventBase & { type: 'customer_receipt'; customerId: string; amountPaise: bigint; tdsDeductedPaise?: bigint })
  | (EventBase & { type: 'vendor_payment'; vendorId: string; amountPaise: bigint })
  | (EventBase & {
      type: 'stock_adjustment';
      /** Signed: positive = gain found on count, negative = loss */
      valuePaise: bigint;
      inventoryKey?: InventoryKey;
    })
  | (EventBase & {
      type: 'interstate_stock_transfer';
      /** Transfer (invoice) value between registrations */
      taxablePaise: bigint;
      gst: GstParts;
      /** Book cost of the stock leaving the sending GSTIN */
      costPaise: bigint;
      fromInventoryKey?: InventoryKey;
      toInventoryKey?: InventoryKey;
      fromUnitId?: string;
      toUnitId?: string;
    });

export type PostingEventType = PostingEvent['type'];

export interface VoucherLine {
  accountKey: AccountKey;
  accountId: string;
  debitPaise: bigint;
  creditPaise: bigint;
  partyId?: string;
  costCentreId?: string;
  sourceType: string;
  sourceId: string;
}

export interface Voucher {
  voucherType: VoucherType;
  lines: VoucherLine[];
}

export class PostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostingError';
  }
}

/** Throw unless every line is one-sided and non-negative and Σ debit = Σ credit (> 0). */
export function assertBalanced(lines: Pick<VoucherLine, 'debitPaise' | 'creditPaise'>[]): void {
  if (lines.length === 0) throw new PostingError('Voucher has no lines');
  let dr = 0n;
  let cr = 0n;
  lines.forEach((l, i) => {
    if (l.debitPaise < 0n || l.creditPaise < 0n) throw new PostingError(`Line ${i + 1} has a negative amount`);
    if (l.debitPaise > 0n && l.creditPaise > 0n) throw new PostingError(`Line ${i + 1} has both debit and credit`);
    if (l.debitPaise === 0n && l.creditPaise === 0n) throw new PostingError(`Line ${i + 1} is zero`);
    dr += l.debitPaise;
    cr += l.creditPaise;
  });
  if (dr !== cr) throw new PostingError(`Voucher not balanced: debit ${dr} ≠ credit ${cr}`);
}

const GST_INPUT: Record<keyof GstParts, AccountKey> = {
  cgst: 'gst_input_cgst',
  sgst: 'gst_input_sgst',
  igst: 'gst_input_igst',
  cess: 'gst_input_cess',
};
const GST_OUTPUT: Record<keyof GstParts, AccountKey> = {
  cgst: 'gst_output_cgst',
  sgst: 'gst_output_sgst',
  igst: 'gst_output_igst',
  cess: 'gst_output_cess',
};

function gstTotal(g: GstParts): bigint {
  return (g.cgst ?? 0n) + (g.sgst ?? 0n) + (g.igst ?? 0n) + (g.cess ?? 0n);
}

export function buildVoucher(event: PostingEvent, accounts: AccountMap): Voucher {
  const lines: VoucherLine[] = [];
  const cc = event.costCentreId;

  /** Add a line; a signed amount < 0 flips to the other side, zero is skipped. */
  const post = (key: AccountKey, side: 'dr' | 'cr', amount: bigint, partyId?: string): void => {
    if (amount === 0n) return;
    let s = side;
    let a = amount;
    if (a < 0n) {
      a = -a;
      s = side === 'dr' ? 'cr' : 'dr';
    }
    const accountId = accounts[key];
    if (!accountId) throw new PostingError(`No account mapped for "${key}" (event ${event.type})`);
    lines.push({
      accountKey: key,
      accountId,
      debitPaise: s === 'dr' ? a : 0n,
      creditPaise: s === 'cr' ? a : 0n,
      ...(partyId ? { partyId } : {}),
      ...(cc ? { costCentreId: cc } : {}),
      sourceType: event.sourceType,
      sourceId: event.sourceId,
    });
  };
  const postGst = (g: GstParts, map: Record<keyof GstParts, AccountKey>, side: 'dr' | 'cr'): void => {
    for (const k of ['cgst', 'sgst', 'igst', 'cess'] as const) {
      const v = g[k] ?? 0n;
      if (v < 0n) throw new PostingError(`GST ${k} cannot be negative`);
      post(map[k], side, v);
    }
  };
  const nonNeg = (v: bigint, label: string): void => {
    if (v < 0n) throw new PostingError(`${label} cannot be negative`);
  };

  let voucherType: VoucherType = 'journal';

  switch (event.type) {
    case 'grn_accepted': {
      nonNeg(event.valuePaise, 'GRN value');
      post(event.inventoryKey ?? 'inventory_raw', 'dr', event.valuePaise);
      post('grni', 'cr', event.valuePaise);
      break;
    }
    case 'vendor_bill_booked': {
      voucherType = 'purchase';
      nonNeg(event.grniPaise, 'GRNI value');
      const diff = event.rateDifferencePaise ?? 0n;
      post('grni', 'dr', event.grniPaise);
      postGst(event.gst, GST_INPUT, 'dr');
      // Dearer bill: Dr variance/inventory; cheaper bill: Cr variance/inventory.
      post(event.rateDifferenceTo ?? 'purchase_price_variance', 'dr', diff);
      const payable = event.grniPaise + gstTotal(event.gst) + diff;
      nonNeg(payable, 'Vendor payable');
      post('vendor_payable', 'cr', payable, event.vendorId);
      break;
    }
    case 'tds_on_vendor': {
      nonNeg(event.tdsPaise, 'TDS');
      post('vendor_payable', 'dr', event.tdsPaise, event.vendorId);
      post('tds_payable', 'cr', event.tdsPaise);
      break;
    }
    case 'material_issued': {
      nonNeg(event.valuePaise, 'Issue value');
      post('wip', 'dr', event.valuePaise);
      post(event.inventoryKey ?? 'inventory_raw', 'cr', event.valuePaise);
      break;
    }
    case 'production_absorption': {
      nonNeg(event.machinePaise, 'Machine absorption');
      nonNeg(event.labourPaise, 'Labour absorption');
      post('wip', 'dr', event.machinePaise + event.labourPaise);
      post('production_overhead_absorbed', 'cr', event.machinePaise + event.labourPaise);
      break;
    }
    case 'jobwork_bill': {
      voucherType = 'purchase';
      nonNeg(event.valuePaise, 'Job-work value');
      post('wip_jobwork', 'dr', event.valuePaise);
      postGst(event.gst, GST_INPUT, 'dr');
      post('vendor_payable', 'cr', event.valuePaise + gstTotal(event.gst), event.vendorId);
      break;
    }
    case 'fg_received': {
      nonNeg(event.valuePaise, 'FG value');
      post('inventory_fg', 'dr', event.valuePaise);
      post('wip', 'cr', event.valuePaise);
      break;
    }
    case 'wo_close_variance': {
      post('production_variance', 'dr', event.variancePaise);
      post('wip', 'cr', event.variancePaise);
      break;
    }
    case 'scrap_booked': {
      nonNeg(event.valuePaise, 'Scrap value');
      post('scrap_loss', 'dr', event.valuePaise);
      post('wip', 'cr', event.valuePaise);
      break;
    }
    case 'sales_invoice': {
      voucherType = 'sales';
      nonNeg(event.taxablePaise, 'Taxable value');
      const ro = event.roundOffPaise ?? 0n;
      post('customer_receivable', 'dr', event.taxablePaise + gstTotal(event.gst) + ro, event.customerId);
      post('sales', 'cr', event.taxablePaise);
      postGst(event.gst, GST_OUTPUT, 'cr');
      post('round_off', 'cr', ro);
      break;
    }
    case 'cogs': {
      nonNeg(event.costPaise, 'COGS');
      post('cogs', 'dr', event.costPaise);
      post('inventory_fg', 'cr', event.costPaise);
      break;
    }
    case 'sales_return': {
      voucherType = 'credit_note';
      nonNeg(event.taxablePaise, 'Taxable value');
      const ro = event.roundOffPaise ?? 0n;
      post('sales_return', 'dr', event.taxablePaise);
      postGst(event.gst, GST_OUTPUT, 'dr');
      post('round_off', 'dr', ro);
      post('customer_receivable', 'cr', event.taxablePaise + gstTotal(event.gst) + ro, event.customerId);
      const rev = event.cogsReversalPaise ?? 0n;
      nonNeg(rev, 'COGS reversal');
      post('inventory_fg', 'dr', rev);
      post('cogs', 'cr', rev);
      break;
    }
    case 'purchase_return': {
      voucherType = 'debit_note';
      nonNeg(event.valuePaise, 'Return value');
      post('vendor_payable', 'dr', event.valuePaise + gstTotal(event.gst), event.vendorId);
      post(event.inventoryKey ?? 'inventory_raw', 'cr', event.valuePaise);
      postGst(event.gst, GST_INPUT, 'cr');
      break;
    }
    case 'customer_receipt': {
      voucherType = 'receipt';
      const tds = event.tdsDeductedPaise ?? 0n;
      nonNeg(event.amountPaise, 'Receipt amount');
      nonNeg(tds, 'TDS deducted');
      post('bank', 'dr', event.amountPaise);
      post('tds_receivable', 'dr', tds);
      post('customer_receivable', 'cr', event.amountPaise + tds, event.customerId);
      break;
    }
    case 'vendor_payment': {
      voucherType = 'payment';
      nonNeg(event.amountPaise, 'Payment amount');
      post('vendor_payable', 'dr', event.amountPaise, event.vendorId);
      post('bank', 'cr', event.amountPaise);
      break;
    }
    case 'stock_adjustment': {
      // Gain: Dr inventory / Cr stock adjustment. Loss: the reverse (handled by the sign).
      post(event.inventoryKey ?? 'inventory_raw', 'dr', event.valuePaise);
      post('stock_adjustment', 'cr', event.valuePaise);
      break;
    }
    case 'interstate_stock_transfer': {
      // ASSUMPTION: "sale/purchase between registrations" in one set of books, both sides in one voucher:
      //  sender:   Dr inter-unit receivable (value + GST) / Cr stock transfer sales / Cr GST output
      //            Dr stock transfer cost / Cr sender inventory (book cost)
      //  receiver: Dr receiver inventory (transfer value) / Dr GST input / Cr inter-unit payable
      nonNeg(event.taxablePaise, 'Transfer value');
      nonNeg(event.costPaise, 'Transfer cost');
      const gross = event.taxablePaise + gstTotal(event.gst);
      post('inter_unit_receivable', 'dr', gross, event.toUnitId);
      post('stock_transfer_sales', 'cr', event.taxablePaise);
      postGst(event.gst, GST_OUTPUT, 'cr');
      post('stock_transfer_cost', 'dr', event.costPaise);
      post(event.fromInventoryKey ?? 'inventory_fg', 'cr', event.costPaise);
      post(event.toInventoryKey ?? 'inventory_raw', 'dr', event.taxablePaise);
      postGst(event.gst, GST_INPUT, 'dr');
      post('inter_unit_payable', 'cr', gross, event.fromUnitId);
      break;
    }
    default: {
      const never: never = event;
      throw new PostingError(`Unknown posting event ${(never as { type: string }).type}`);
    }
  }

  if (lines.length === 0) throw new PostingError(`Nothing to post for ${event.type}: all amounts are zero`);
  assertBalanced(lines);
  return { voucherType, lines };
}
