import { Injectable } from '@nestjs/common';
import { computeInvoiceTotals } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { addDays, d, dec, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { SettingsService } from '../platform/settings.service';
import { PostingService } from '../accounts/posting.service';
import { StockService } from '../stores/stock.service';
import { StoresService } from '../stores/stores.service';
import { EinvoiceService } from './einvoice.service';

export interface InvoiceInput {
  sales_order_id: string;
  doc_date: string;
  lines: Array<{ sales_order_line_id: string; qty: number; lot_id?: string }>;
  transport?: { distance_km?: number; vehicle_no?: string; transporter_id?: string; transporter_name?: string; lr_no?: string };
}

/**
 * Dispatch and logistics (SPEC §8.11). One action: invoice (with packing data), stock out of
 * QC-released finished goods, sales + COGS postings, then live IRN and e-way bill.
 */
@Injectable()
export class DispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly einvoice: EinvoiceService,
    private readonly clock: Clock,
  ) {}

  /** Orders with QC-released finished stock ready to dispatch. */
  async ready(companyId: string, plantId: string) {
    const fg = await this.prisma.warehouse.findFirst({ where: { plant_id: plantId, kind: 'fg' } });
    if (!fg) return [];
    const lines = await this.prisma.sales_order_line.findMany({ where: { sales_order: { company_id: companyId, plant_id: plantId, status: { in: ['accepted', 'in_production', 'ready', 'partially_dispatched'] } } }, include: { sales_order: true } });
    const out = [];
    for (const l of lines) {
      const pending = num(l.qty) - num(l.dispatched_qty);
      if (pending <= 0) continue;
      const lots = await this.stock.availableLots(this.prisma, l.item_id, fg.id);
      const available = lots.reduce((s, x) => s + x.qty, 0);
      out.push({ so: l.sales_order.doc_no, sales_order_id: l.sales_order_id, line_id: l.id, item_id: l.item_id, pending, available, ready: available > 0, delivery_date: l.delivery_date });
    }
    return out;
  }

  async createInvoice(tx: Tx, companyId: string, i: InvoiceInput) {
    const so = await tx.sales_order.findUniqueOrThrow({ where: { id: i.sales_order_id }, include: { lines: true } });
    if (['credit_hold', 'margin_hold', 'cancelled', 'draft'].includes(so.status)) fail('so_state', `Order ${so.doc_no} is ${so.status}`);
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: so.customer_id } });
    const plant = await tx.plant.findUniqueOrThrow({ where: { id: so.plant_id } });
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: plant.gst_registration_id } });
    const fg = await this.stores.warehouseOfKind(tx, so.plant_id, 'fg');
    const docDate = d(i.doc_date);
    const lineData = [];
    for (const l of i.lines) {
      const sl = so.lines.find((x) => x.id === l.sales_order_line_id);
      if (!sl) fail('bad_line', 'Line does not belong to this order');
      if (l.qty > num(sl!.qty) - num(sl!.dispatched_qty) + 1e-6) fail('over_dispatch', `Only ${num(sl!.qty) - num(sl!.dispatched_qty)} pending on this line`);
      // Dispatch quantity cannot exceed QC-released finished stock (SPEC §8.11 accept).
      const lots = await this.stock.availableLots(tx, sl!.item_id, fg.id);
      const avail = lots.filter((x) => !l.lot_id || x.id === l.lot_id).reduce((s, x) => s + x.qty, 0);
      if (l.qty > avail + 1e-6) fail('not_released', `Only ${avail} QC-released finished pieces available`, 'qty');
      lineData.push({ sl: sl!, qty: l.qty, lots: lots.filter((x) => !l.lot_id || x.id === l.lot_id) });
    }
    const totals = computeInvoiceTotals(lineData.map((x) => ({ qty: x.qty, ratePaise: x.sl.rate_paise, gstPercent: num(x.sl.gst_percent) })), { supplierStateCode: reg.state_code, placeOfSupplyStateCode: cust.state_code, roundOffToRupee: true });
    const docNo = await this.series.next(tx, companyId, 'invoice', so.plant_id, docDate);
    const einv = await this.einvoice.applicable(tx, companyId);
    const inv = await tx.invoice.create({
      data: {
        company_id: companyId, plant_id: so.plant_id, gst_registration_id: reg.id, doc_no: docNo, doc_date: docDate, customer_id: cust.id, sales_order_id: so.id, place_of_supply: cust.state_code,
        taxable_paise: totals.taxablePaise, cgst_paise: totals.cgst, sgst_paise: totals.sgst, igst_paise: totals.igst, round_off_paise: totals.roundOffPaise, total_paise: totals.grandTotalPaise,
        due_date: d(addDays(i.doc_date, cust.credit_days)), einvoice_status: einv ? 'pending' : 'not_applicable', transport: (i.transport ?? {}) as any, source_type: 'sales_order', source_id: so.id, created_by: actorId(),
      },
    });
    let cogs = 0n;
    for (const [k, x] of lineData.entries()) {
      const item = await tx.item.findUniqueOrThrow({ where: { id: x.sl.item_id } });
      let need = x.qty;
      let cost = 0n;
      let firstLot: string | null = null;
      for (const lot of x.lots) {
        if (need <= 1e-9) break;
        const take = Math.min(need, lot.qty);
        const sle = await this.stock.issue(tx, { companyId, docDate, refType: 'invoice', refId: inv.id, itemId: item.id, warehouseId: fg.id, lotId: lot.id, qty: take, idempotencyKey: `inv:${inv.id}:${k}:${lot.id}` });
        cost += sle.value_out_paise;
        firstLot ??= lot.id;
        need = Math.round((need - take) * 10000) / 10000;
      }
      cogs += cost;
      const t = totals.lines[k];
      await tx.invoice_line.create({ data: { invoice_id: inv.id, item_id: item.id, description: item.name, hsn: item.hsn ?? '', qty: dec(x.qty), uom: item.uom, rate_paise: x.sl.rate_paise, taxable_paise: t.taxablePaise, gst_percent: x.sl.gst_percent, cgst_paise: t.cgst, sgst_paise: t.sgst, igst_paise: t.igst, lot_id: firstLot, cost_paise: cost } });
      await tx.sales_order_line.update({ where: { id: x.sl.id }, data: { dispatched_qty: dec(num(x.sl.dispatched_qty) + x.qty) } });
    }
    await this.posting.post(tx, { companyId, plantId: so.plant_id, docDate, partyType: 'customer', narration: `Invoice ${docNo} ${cust.name}`, event: { type: 'sales_invoice', sourceType: 'invoice', sourceId: inv.id, customerId: cust.id, taxablePaise: totals.taxablePaise, gst: { cgst: totals.cgst, sgst: totals.sgst, igst: totals.igst }, roundOffPaise: totals.roundOffPaise } });
    if (cogs > 0n) await this.posting.post(tx, { companyId, plantId: so.plant_id, docDate, event: { type: 'cogs', sourceType: 'invoice', sourceId: inv.id, costPaise: cogs } });
    const lines = await tx.sales_order_line.findMany({ where: { sales_order_id: so.id } });
    const all = lines.every((l) => num(l.dispatched_qty) >= num(l.qty) - 1e-6);
    await tx.sales_order.update({ where: { id: so.id }, data: { status: all ? 'dispatched' : 'partially_dispatched' } });
    if (i.transport) await tx.proof_of_delivery.create({ data: { company_id: companyId, invoice_id: inv.id } });
    await this.audit.record(tx, 'invoice', inv.id, 'create', undefined, inv);
    await this.bus.emit(tx, {
      type: 'invoice.saved', companyId, plantId: so.plant_id, entityType: 'invoice', entityId: inv.id,
      payload: { doc_no: docNo, so_no: so.doc_no, customer_name: cust.name, customer_whatsapp: cust.whatsapp, total_paise: totals.grandTotalPaise.toString(), due_date: addDays(i.doc_date, cust.credit_days), einvoice: einv, related: [{ type: 'sales_order', id: so.id }] },
    });
    return inv;
  }

  /** Save + live IRN in one user action (SPEC §10.2). */
  async dispatch(companyId: string, i: InvoiceInput) {
    const inv = await this.prisma.tx((tx) => this.createInvoice(tx, companyId, i));
    let einvoice: any = { status: 'not_applicable' };
    if (inv.einvoice_status === 'pending') einvoice = await this.einvoice.generate(inv.id);
    return { invoice: await this.prisma.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { lines: true } }), einvoice, steps: (await this.prisma.einvoice.findUnique({ where: { doc_id: inv.id } }))?.steps ?? [] };
  }

  /** Printing without IRN is blocked when e-invoicing applies (override permission). */
  async assertPrintable(invoiceId: string, canOverride: boolean) {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (inv.einvoice_status !== 'not_applicable' && inv.einvoice_status !== 'generated' && !canOverride) {
      fail('irn_required', 'This invoice cannot be printed until its IRN is generated');
    }
    return inv;
  }

  /** Cancel: IRN within the window, reverse vouchers, stock back to FG. */
  async cancel(companyId: string, invoiceId: string, reasonCode: string, remark: string) {
    return this.prisma.tx(async (tx) => {
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
      if (inv.status === 'cancelled') fail('already_cancelled', 'Invoice already cancelled');
      if (inv.received_paise > 0n) fail('has_receipts', 'Invoice has receipts allocated; raise a credit note');
      await this.einvoice.cancel(tx, invoiceId, reasonCode, remark);
      const docDate = d(istDate(this.clock.now()));
      await this.posting.reverseBySource(tx, 'invoice', inv.id, docDate, `Invoice cancelled: ${remark}`);
      const fg = await this.stores.warehouseOfKind(tx, inv.plant_id, 'fg');
      for (const l of inv.lines) {
        await this.stock.receive(tx, { companyId, docDate, refType: 'invoice_cancel', refId: inv.id, refLineId: l.id, itemId: l.item_id, warehouseId: fg.id, lotId: l.lot_id, qty: num(l.qty), valuePaise: l.cost_paise, idempotencyKey: `invc:${l.id}` });
        if (inv.sales_order_id) {
          const sl = await tx.sales_order_line.findFirst({ where: { sales_order_id: inv.sales_order_id, item_id: l.item_id } });
          if (sl) await tx.sales_order_line.update({ where: { id: sl.id }, data: { dispatched_qty: dec(Math.max(0, num(sl.dispatched_qty) - num(l.qty))) } });
        }
      }
      if (inv.sales_order_id) await tx.sales_order.update({ where: { id: inv.sales_order_id }, data: { status: 'accepted' } });
      const r = await tx.invoice.update({ where: { id: inv.id }, data: { status: 'cancelled', einvoice_status: inv.einvoice_status === 'generated' ? 'cancelled' : inv.einvoice_status } });
      await this.bus.emit(tx, { type: 'invoice.cancelled', companyId, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, reason: remark } });
      return r;
    });
  }

  async recordPod(tx: Tx, invoiceId: string, fileId?: string) {
    const pod = await tx.proof_of_delivery.findFirst({ where: { invoice_id: invoiceId } });
    if (!pod) fail('no_pod', 'No dispatch with transport on this invoice');
    const r = await tx.proof_of_delivery.update({ where: { id: pod!.id }, data: { status: 'received', received_at: this.clock.now(), file_id: fileId } });
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    await this.bus.emit(tx, { type: 'pod.received', companyId: inv.company_id, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no } });
    return r;
  }
}
