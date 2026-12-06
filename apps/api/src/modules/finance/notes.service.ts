import { Injectable } from '@nestjs/common';
import { computeInvoiceTotals, mulQtyRate, roundHalfUp, splitGst } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec, num } from '../../common/util';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { PostingService } from '../accounts/posting.service';
import { StockService } from '../stores/stock.service';
import { StoresService } from '../stores/stores.service';
import { EinvoiceService } from '../dispatch/einvoice.service';

const invKey = (type: string) => (type === 'bought_out' ? 'inventory_bought_out' : type === 'finished' || type === 'semi_finished' ? 'inventory_fg' : 'inventory_raw') as any;

/**
 * Sales returns / credit notes and purchase returns / debit notes (SPEC §8.1, §8.11, §8.12).
 * A note is adjusted against its original document first; any excess stays open as a credit
 * with the party. Credit notes go through the e-invoice flow as doc type CRN.
 */
@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly einvoice: EinvoiceService,
  ) {}

  /**
   * Credit note against an invoice. `return_to`: 'qc_hold' (goods back, inspect first),
   * 'rejected' (goods back, unusable) or 'none' (rate / commercial credit only, no stock).
   */
  async createCreditNote(tx: Tx, companyId: string, p: { invoice_id: string; doc_date: string; reason: string; return_to: 'qc_hold' | 'rejected' | 'none'; lines: Array<{ invoice_line_id: string; qty: number; rate_paise?: bigint }> }) {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: p.invoice_id }, include: { lines: true } });
    if (inv.doc_type !== 'INV' || inv.status !== 'saved') fail('invoice_state', 'Credit notes are raised against saved tax invoices');
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: inv.gst_registration_id } });
    const already = await tx.invoice_line.findMany({ where: { invoice: { source_type: 'invoice', source_id: inv.id, status: 'saved', doc_type: 'CRN' } } });
    const picked = p.lines.map((l) => {
      const il = inv.lines.find((x) => x.id === l.invoice_line_id);
      if (!il) fail('bad_line', 'Line does not belong to this invoice');
      const credited = already.filter((a) => a.item_id === il!.item_id).reduce((s, a) => s + num(a.qty), 0);
      if (p.return_to !== 'none' && l.qty > num(il!.qty) - credited + 1e-6) fail('over_return', `Only ${num(il!.qty) - credited} can still be returned on this line`, 'qty');
      return { il: il!, qty: l.qty, rate: l.rate_paise ?? il!.rate_paise };
    });
    const totals = computeInvoiceTotals(picked.map((x) => ({ qty: x.qty, ratePaise: x.rate, gstPercent: num(x.il.gst_percent) })), { supplierStateCode: reg.state_code, placeOfSupplyStateCode: inv.place_of_supply, roundOffToRupee: true });
    const docDate = d(p.doc_date);
    const docNo = await this.series.next(tx, companyId, 'credit_note', inv.plant_id, docDate);
    const crn = await tx.invoice.create({
      data: {
        company_id: companyId, plant_id: inv.plant_id, gst_registration_id: inv.gst_registration_id, doc_no: docNo, doc_date: docDate, doc_type: 'CRN', customer_id: inv.customer_id,
        sales_order_id: inv.sales_order_id, place_of_supply: inv.place_of_supply, taxable_paise: totals.taxablePaise, cgst_paise: totals.cgst, sgst_paise: totals.sgst, igst_paise: totals.igst,
        round_off_paise: totals.roundOffPaise, total_paise: totals.grandTotalPaise, due_date: docDate, einvoice_status: inv.einvoice_status === 'not_applicable' ? 'not_applicable' : 'pending',
        source_type: 'invoice', source_id: inv.id, created_by: actorId(), custom: { reason: p.reason, return_to: p.return_to },
      },
    });
    let cogsBack = 0n;
    const wh = p.return_to === 'none' ? null : await this.stores.warehouseOfKind(tx, inv.plant_id, p.return_to);
    for (const [k, x] of picked.entries()) {
      const unitCost = num(x.il.qty) ? roundHalfUp(x.il.cost_paise * 10000n, BigInt(Math.round(num(x.il.qty) * 10000))) : 0n;
      const cost = p.return_to === 'none' ? 0n : mulQtyRate(x.qty, unitCost);
      const t = totals.lines[k];
      let lotId: string | null = null;
      if (wh) {
        const lot = await tx.lot.create({ data: { company_id: companyId, item_id: x.il.item_id, lot_no: `${docNo}-${k + 1}`, qc_status: p.return_to === 'qc_hold' ? 'hold' : 'rejected', source_type: 'credit_note', source_id: crn.id, parent_lot_ids: x.il.lot_id ? [x.il.lot_id] : [] } });
        lotId = lot.id;
        await this.stock.receive(tx, { companyId, docDate, refType: 'credit_note', refId: crn.id, refLineId: x.il.id, itemId: x.il.item_id, warehouseId: wh.id, lotId, qty: x.qty, valuePaise: cost, idempotencyKey: `crn:${crn.id}:${k}` });
        cogsBack += cost;
      }
      await tx.invoice_line.create({ data: { invoice_id: crn.id, item_id: x.il.item_id, description: x.il.description, hsn: x.il.hsn, qty: dec(x.qty), uom: x.il.uom, rate_paise: x.rate, taxable_paise: t.taxablePaise, gst_percent: x.il.gst_percent, cgst_paise: t.cgst, sgst_paise: t.sgst, igst_paise: t.igst, lot_id: lotId, cost_paise: cost } });
    }
    await this.posting.post(tx, {
      companyId, plantId: inv.plant_id, docDate, partyType: 'customer', narration: `Credit note ${docNo} against ${inv.doc_no}: ${p.reason}`,
      event: { type: 'sales_return', sourceType: 'credit_note', sourceId: crn.id, customerId: inv.customer_id, taxablePaise: totals.taxablePaise, gst: { cgst: totals.cgst, sgst: totals.sgst, igst: totals.igst }, roundOffPaise: totals.roundOffPaise, cogsReversalPaise: cogsBack },
    });
    // Adjust against the original invoice first.
    const adjust = [totals.grandTotalPaise, inv.total_paise - inv.received_paise].reduce((a, b) => (a < b ? a : b));
    if (adjust > 0n) {
      await tx.invoice.update({ where: { id: inv.id }, data: { received_paise: inv.received_paise + adjust } });
      await tx.invoice.update({ where: { id: crn.id }, data: { received_paise: adjust } });
    }
    await this.audit.record(tx, 'invoice', crn.id, 'create', undefined, crn);
    await this.bus.emit(tx, { type: 'credit_note.saved', companyId, plantId: inv.plant_id, entityType: 'invoice', entityId: crn.id, payload: { doc_no: docNo, against: inv.doc_no, reason: p.reason, total_paise: totals.grandTotalPaise.toString(), related: [{ type: 'invoice', id: inv.id }] } });
    if (p.return_to === 'qc_hold') {
      await this.bus.emit(tx, { type: 'sales_return.inspection_pending', companyId, plantId: inv.plant_id, entityType: 'invoice', entityId: crn.id, payload: { doc_no: docNo, customer_id: inv.customer_id } });
    }
    return crn;
  }

  /** What can still be credited on an invoice, line by line (for the credit-note screen). */
  async creditSource(companyId: string, invoiceId: string) {
    const inv = await this.prisma.invoice.findFirstOrThrow({ where: { id: invoiceId, company_id: companyId }, include: { lines: true } });
    const cust = await this.prisma.customer.findUniqueOrThrow({ where: { id: inv.customer_id } });
    const reg = await this.prisma.gst_registration.findUniqueOrThrow({ where: { id: inv.gst_registration_id } });
    const notes = await this.prisma.invoice.findMany({ where: { source_type: 'invoice', source_id: inv.id, doc_type: 'CRN', status: 'saved' }, include: { lines: true }, orderBy: { doc_date: 'asc' } });
    const credited = (itemId: string) => notes.flatMap((n) => n.lines).filter((l) => l.item_id === itemId).reduce((s, l) => s + num(l.qty), 0);
    return {
      invoice: { id: inv.id, doc_no: inv.doc_no, doc_date: inv.doc_date, doc_type: inv.doc_type, status: inv.status, customer_id: cust.id, customer_name: cust.name, total_paise: inv.total_paise, open_paise: inv.total_paise - inv.received_paise, inter_state: reg.state_code !== inv.place_of_supply, supplier_state: reg.state_code, place_of_supply: inv.place_of_supply, einvoice_status: inv.einvoice_status },
      lines: inv.lines.map((l) => ({ invoice_line_id: l.id, item_id: l.item_id, description: l.description, hsn: l.hsn, uom: l.uom, qty: num(l.qty), rate_paise: l.rate_paise, gst_percent: num(l.gst_percent), credited_qty: credited(l.item_id), returnable_qty: Math.max(0, Math.round((num(l.qty) - credited(l.item_id)) * 10000) / 10000) })),
      credit_notes: notes.map((n) => ({ id: n.id, doc_no: n.doc_no, doc_date: n.doc_date, total_paise: n.total_paise, einvoice_status: n.einvoice_status, reason: (n.custom as any)?.reason ?? null })),
    };
  }

  /** What can still be debited on a vendor bill, line by line (for the debit-note screen). */
  async debitSource(companyId: string, billId: string) {
    const bill = await this.prisma.vendor_bill.findFirstOrThrow({ where: { id: billId, company_id: companyId }, include: { lines: true } });
    const vendor = await this.prisma.vendor.findUniqueOrThrow({ where: { id: bill.vendor_id } });
    const plant = await this.prisma.plant.findUniqueOrThrow({ where: { id: bill.plant_id } });
    const reg = await this.prisma.gst_registration.findUniqueOrThrow({ where: { id: plant.gst_registration_id } });
    const notes = await this.prisma.vendor_bill.findMany({ where: { company_id: companyId, kind: 'debit_note', custom: { path: ['against'], equals: bill.id } }, include: { lines: true }, orderBy: { doc_date: 'asc' } });
    const items = await this.prisma.item.findMany({ where: { id: { in: bill.lines.map((l) => l.item_id) } } });
    const debited = (lineItem: string, grnLine: string | null) => notes.flatMap((n) => n.lines).filter((l) => l.item_id === lineItem && l.grn_line_id === grnLine).reduce((s, l) => s + num(l.qty), 0);
    return {
      bill: { id: bill.id, doc_no: bill.doc_no, doc_date: bill.doc_date, kind: bill.kind, status: bill.status, vendor_id: vendor.id, vendor_name: vendor.name, vendor_invoice_no: bill.vendor_invoice_no, plant_id: bill.plant_id, total_paise: bill.total_paise, open_paise: bill.total_paise - bill.tds_paise - bill.paid_paise, inter_state: vendor.state_code !== reg.state_code },
      lines: bill.lines.map((l) => {
        const it = items.find((i) => i.id === l.item_id)!;
        const done = debited(l.item_id, l.grn_line_id);
        return { bill_line_id: l.id, item_id: l.item_id, item_code: it.code, item_name: it.name, uom: it.uom, qty: num(l.qty), rate_paise: l.rate_paise, gst_percent: num(l.gst_percent), debited_qty: done, returnable_qty: Math.max(0, Math.round((num(l.qty) - done) * 10000) / 10000) };
      }),
      debit_notes: notes.map((n) => ({ id: n.id, doc_no: n.doc_no, doc_date: n.doc_date, total_paise: n.total_paise, reason: (n.custom as any)?.reason ?? null })),
      // Stores the goods can leave from, with the lots of this bill's items (held / rejected included:
      // they are going back). Served here so the accounts user needs no stores permissions.
      stores: await Promise.all(
        (await this.prisma.warehouse.findMany({ where: { plant_id: bill.plant_id, kind: { in: ['rejected', 'stores'] } }, orderBy: { kind: 'asc' } })).map(async (w) => ({
          id: w.id, code: w.code, name: w.name, kind: w.kind,
          lots: Object.fromEntries(await Promise.all(items.map(async (it) => [it.id, await this.lotsIn(it.id, w.id)]))),
        })),
      ),
    };
  }

  private async lotsIn(itemId: string, warehouseId: string) {
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT l.id, l.lot_no, l.heat_no, l.qc_status, SUM(s.qty_in) - SUM(s.qty_out) AS qty
        FROM stock_ledger_entry s JOIN lot l ON l.id = s.lot_id
       WHERE s.item_id = ${itemId}::uuid AND s.warehouse_id = ${warehouseId}::uuid
       GROUP BY l.id HAVING SUM(s.qty_in) - SUM(s.qty_out) > 0 ORDER BY l.created_at`;
    return rows.map((r) => ({ id: r.id, lot_no: r.lot_no, heat_no: r.heat_no, qc_status: r.qc_status, qty: num(r.qty) }));
  }

  /** Save + IRN for the credit note when e-invoicing applies. */
  async creditNote(companyId: string, p: Parameters<NotesService['createCreditNote']>[2]) {
    const crn = await this.prisma.tx((tx) => this.createCreditNote(tx, companyId, p));
    const einvoice = crn.einvoice_status === 'pending' ? await this.einvoice.generate(crn.id) : { status: 'not_applicable' };
    return { credit_note: await this.prisma.invoice.findUniqueOrThrow({ where: { id: crn.id }, include: { lines: true } }), einvoice };
  }

  /**
   * Debit note to a vendor for goods returned after the bill was booked (or a rate claim).
   * Goods leave `from_warehouse` (default: rejected). Posts purchase_return:
   * Dr vendor payable / Cr inventory + GST input. Adjusted against the original bill first.
   */
  async createDebitNote(tx: Tx, companyId: string, p: { bill_id: string; doc_date: string; reason: string; from_warehouse_id?: string; lines: Array<{ bill_line_id: string; qty: number; lot_id?: string; rate_paise?: bigint; return_goods?: boolean }> }) {
    const bill = await tx.vendor_bill.findUniqueOrThrow({ where: { id: p.bill_id }, include: { lines: true } });
    if (bill.kind === 'debit_note') fail('bill_kind', 'Raise the debit note against the original bill');
    if (bill.status === 'on_hold') fail('bill_on_hold', 'Release or correct the held bill first');
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: bill.vendor_id } });
    const plant = await tx.plant.findUniqueOrThrow({ where: { id: bill.plant_id } });
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: plant.gst_registration_id } });
    const docDate = d(p.doc_date);
    const docNo = await this.series.next(tx, companyId, 'debit_note', bill.plant_id, docDate);
    let value = 0n, cgst = 0n, sgst = 0n, igst = 0n;
    const byKey = new Map<string, bigint>();
    const dn = await tx.vendor_bill.create({ data: { company_id: companyId, plant_id: bill.plant_id, doc_no: docNo, doc_date: docDate, vendor_id: vendor.id, vendor_invoice_no: `DN against ${bill.vendor_invoice_no}`, vendor_invoice_date: docDate, acceptance_date: docDate, po_id: bill.po_id, taxable_paise: 0n, total_paise: 0n, due_date: docDate, match_status: 'matched', kind: 'debit_note', status: 'booked', created_by: actorId(), custom: { reason: p.reason, against: bill.id } } });
    for (const l of p.lines) {
      const bl = bill.lines.find((x) => x.id === l.bill_line_id);
      if (!bl) fail('bad_line', 'Line does not belong to this bill');
      const earlier = await tx.vendor_bill_line.findMany({ where: { item_id: bl!.item_id, grn_line_id: bl!.grn_line_id, bill: { kind: 'debit_note', custom: { path: ['against'], equals: bill.id } }, NOT: { bill_id: dn.id } } });
      const left = num(bl!.qty) - earlier.reduce((x, e) => x + num(e.qty), 0);
      if (l.qty > left + 1e-6) fail('over_return', `Only ${Math.max(0, left)} can still be debited on this line`, 'qty');
      const item = await tx.item.findUniqueOrThrow({ where: { id: bl!.item_id } });
      const rate = l.rate_paise ?? bl!.rate_paise;
      const taxable = mulQtyRate(l.qty, rate);
      const gst = splitGst({ taxablePaise: taxable, ratePercent: num(bl!.gst_percent), supplierStateCode: vendor.state_code, placeOfSupplyStateCode: reg.state_code });
      cgst += gst.cgst; sgst += gst.sgst; igst += gst.igst; value += taxable;
      if (l.return_goods !== false) {
        const wh = p.from_warehouse_id ? await tx.warehouse.findUniqueOrThrow({ where: { id: p.from_warehouse_id } }) : await this.stores.warehouseOfKind(tx, bill.plant_id, 'rejected');
        // Stock leaves at book value; any difference to the bill rate is price variance.
        const sle = await this.stock.issue(tx, { companyId, docDate, refType: 'debit_note', refId: dn.id, refLineId: bl!.id, itemId: item.id, warehouseId: wh.id, lotId: l.lot_id, qty: l.qty, allowBlockedLot: true, idempotencyKey: `dn:${dn.id}:${bl!.id}` });
        byKey.set(invKey(item.type), (byKey.get(invKey(item.type)) ?? 0n) + sle.value_out_paise);
        byKey.set('purchase_price_variance', (byKey.get('purchase_price_variance') ?? 0n) + (taxable - sle.value_out_paise));
      } else {
        byKey.set('purchase_price_variance', (byKey.get('purchase_price_variance') ?? 0n) + taxable);
      }
      await tx.vendor_bill_line.create({ data: { bill_id: dn.id, item_id: item.id, qty: dec(l.qty), rate_paise: rate, gst_percent: bl!.gst_percent, grn_line_id: bl!.grn_line_id, po_line_id: bl!.po_line_id } });
    }
    const total = value + cgst + sgst + igst;
    await tx.vendor_bill.update({ where: { id: dn.id }, data: { taxable_paise: value, cgst_paise: cgst, sgst_paise: sgst, igst_paise: igst, total_paise: total } });
    const lines: Array<{ key: string; debitPaise?: bigint; creditPaise?: bigint; partyId?: string; partyType?: string }> = [{ key: 'vendor_payable', debitPaise: total, partyId: vendor.id, partyType: 'vendor' }];
    for (const [k, v] of byKey) if (v > 0n) lines.push({ key: k, creditPaise: v }); else if (v < 0n) lines.push({ key: k, debitPaise: -v });
    if (cgst) lines.push({ key: 'gst_input_cgst', creditPaise: cgst });
    if (sgst) lines.push({ key: 'gst_input_sgst', creditPaise: sgst });
    if (igst) lines.push({ key: 'gst_input_igst', creditPaise: igst });
    // purchase_return per §9.2 (Dr vendor / Cr inventory + GST input), with the book-vs-bill difference to price variance.
    await this.posting.postKeyed(tx, { companyId, plantId: bill.plant_id, docDate, sourceType: 'debit_note', sourceId: dn.id, eventName: 'purchase_return', narration: `Debit note ${docNo} to ${vendor.name}: ${p.reason}`, lines });
    const open = bill.total_paise - bill.tds_paise - bill.paid_paise;
    const adjust = total < open ? total : open;
    if (adjust > 0n) {
      const paid = bill.paid_paise + adjust;
      await tx.vendor_bill.update({ where: { id: bill.id }, data: { paid_paise: paid, status: paid >= bill.total_paise - bill.tds_paise ? 'paid' : 'partially_paid' } });
      await tx.vendor_bill.update({ where: { id: dn.id }, data: { paid_paise: adjust } });
    }
    await this.audit.record(tx, 'vendor_bill', dn.id, 'create', undefined, dn);
    await this.bus.emit(tx, { type: 'debit_note.saved', companyId, plantId: bill.plant_id, entityType: 'vendor_bill', entityId: dn.id, payload: { doc_no: docNo, vendor_name: vendor.name, vendor_whatsapp: vendor.whatsapp, against: bill.doc_no, reason: p.reason, total_paise: total.toString() } });
    return tx.vendor_bill.findUniqueOrThrow({ where: { id: dn.id }, include: { lines: true } });
  }
}
