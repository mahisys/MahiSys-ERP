import { Injectable, OnModuleInit } from '@nestjs/common';
import { comparePoToQuote, computeCostSheet, CostSheetInput, mulQtyRate } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { ApprovalService } from '../platform/approval.service';
import { SettingsService } from '../platform/settings.service';

const big = (o: any) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

/**
 * Sales and CRM (SPEC §8.1) with estimation (SPEC §8.2).
 * Enter once: enquiry → cost sheet → quotation → customer PO (compared) → sales order.
 */
@Injectable()
export class SalesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly approvals: ApprovalService,
    private readonly settings: SettingsService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.bus.subscribe('sales.approvals', 'approval.decided', async (e, tx) => {
      const p = e.payload as any;
      if (p.final === 'pending') return;
      if (e.entity_type === 'quotation') {
        await tx.quotation.update({ where: { id: e.entity_id }, data: { status: p.final === 'approved' ? 'draft' : 'lost' } });
        if (p.final === 'approved') await tx.cost_sheet.updateMany({ where: { id: { in: (await tx.quotation_line.findMany({ where: { quotation_id: e.entity_id } })).map((l) => l.cost_sheet_id!).filter(Boolean) } }, data: { status: 'approved' } });
      }
      if (e.entity_type === 'sales_order') {
        if (p.final === 'approved') await this.finishAccept(tx, e.entity_id);
        else await tx.sales_order.update({ where: { id: e.entity_id }, data: { status: 'cancelled' } });
      }
    });
  }

  async createEnquiry(tx: Tx, companyId: string, e: { plant_id: string; customer_id: string; doc_date: string; channel?: string; required_by?: string; lines: Array<{ item_id?: string; description: string; qty: number; uom: string }> }) {
    const docNo = await this.series.next(tx, companyId, 'enquiry', e.plant_id, d(e.doc_date));
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: e.customer_id } });
    const enq = await tx.enquiry.create({
      data: {
        company_id: companyId, plant_id: e.plant_id, doc_no: docNo, doc_date: d(e.doc_date), customer_id: e.customer_id, channel: e.channel ?? 'manual',
        required_by: e.required_by ? d(e.required_by) : null, created_by: actorId(),
        lines: { create: e.lines.map((l) => ({ item_id: l.item_id, description: l.description, qty: dec(l.qty), uom: l.uom, needs_feasibility: !l.item_id })) },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, 'enquiry', enq.id, 'create', undefined, enq);
    await this.bus.emit(tx, { type: 'enquiry.logged', companyId, plantId: e.plant_id, entityType: 'enquiry', entityId: enq.id, payload: { doc_no: docNo, customer_name: cust.name, lines: enq.lines.length, needs_feasibility: enq.lines.some((l) => l.needs_feasibility) } });
    return enq;
  }

  /** Pre-fill a cost sheet from released BOM, routing, last purchase rates and work-centre rates. */
  async buildCostInput(tx: Tx, companyId: string, itemId: string, quantity: number, overrides: Partial<CostSheetInput> = {}): Promise<CostSheetInput> {
    const bom = await tx.bom.findFirst({ where: { item_id: itemId, status: 'released' }, include: { lines: true } });
    const routing = await tx.routing.findFirst({ where: { item_id: itemId, status: 'released' }, include: { operations: { orderBy: { seq: 'asc' } } } });
    const materials = [];
    for (const l of bom?.lines ?? []) {
      const it = await tx.item.findUniqueOrThrow({ where: { id: l.child_item_id } });
      // Made children are costed at standard cost; bought at the latest purchase rate.
      const rate = it.make_or_buy === 'make' ? it.standard_cost_paise : it.last_purchase_rate_paise;
      materials.push({ itemCode: it.code, qtyPerUnit: num(l.qty) / num(bom!.base_qty), ratePaise: rate, scrapPercent: num(l.scrap_percent) });
    }
    const operations = [];
    const jobWork = [];
    for (const o of routing?.operations ?? []) {
      if (o.is_outside) { jobWork.push({ process: o.name, ratePerUnitPaise: o.jobwork_rate_paise }); continue; }
      const wc = await tx.work_centre.findUniqueOrThrow({ where: { id: o.work_centre_id } });
      operations.push({ code: `${o.seq} ${o.name}`, setupMinutes: num(o.setup_minutes), cycleMinutes: num(o.cycle_minutes), hourlyRatePaise: wc.hourly_rate_paise, labourHourlyRatePaise: wc.labour_rate_paise || undefined });
    }
    const defaults = (await this.settings.find<{ overhead_percent: number; margin_percent: number; packing_per_unit_paise: string; freight_per_unit_paise: string }>(companyId, 'costing.defaults', new Date(), tx)) ?? { overhead_percent: 10, margin_percent: 15, packing_per_unit_paise: '0', freight_per_unit_paise: '0' };
    return {
      quantity, materials, operations, jobWork, toolingAmortisationPaise: 0n,
      packingPerUnitPaise: BigInt(defaults.packing_per_unit_paise), freightPerUnitPaise: BigInt(defaults.freight_per_unit_paise),
      overheadPercent: defaults.overhead_percent, marginPercent: defaults.margin_percent, ...overrides,
    };
  }

  async saveCostSheet(tx: Tx, companyId: string, p: { item_id: string; enquiry_line_id?: string; customer_id?: string; quantity: number; overrides?: Partial<CostSheetInput> }) {
    const input = await this.buildCostInput(tx, companyId, p.item_id, p.quantity, p.overrides);
    let floor: number | undefined;
    if (p.customer_id) {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: p.customer_id } });
      if (c.margin_floor_percent !== null) floor = num(c.margin_floor_percent);
    }
    floor ??= (await this.settings.find<number>(companyId, 'costing.margin_floor_percent', new Date(), tx)) ?? undefined;
    input.marginFloorPercent = floor;
    const result = computeCostSheet(input);
    const prev = await tx.cost_sheet.findFirst({ where: { item_id: p.item_id, enquiry_line_id: p.enquiry_line_id ?? null }, orderBy: { version: 'desc' } });
    return tx.cost_sheet.create({
      data: {
        company_id: companyId, item_id: p.item_id, enquiry_line_id: p.enquiry_line_id, version: (prev?.version ?? 0) + 1, quantity: dec(p.quantity),
        input: big(input), result: big(result), unit_price_paise: result.unitPricePaise, margin_percent: dec(input.marginPercent), margin_below_floor: result.marginBelowFloor, created_by: actorId(),
      },
    });
  }

  /** Quotation from enquiry lines + cost sheets. Margin below floor holds it for Owner approval. */
  async createQuotation(tx: Tx, companyId: string, q: { plant_id: string; customer_id: string; enquiry_id?: string; doc_date: string; valid_days?: number; payment_terms?: string; lines: Array<{ item_id: string; qty: number; rate_paise?: bigint; delivery_date: string; cost_sheet_id?: string }> }) {
    const docDate = d(q.doc_date);
    const docNo = await this.series.next(tx, companyId, 'quotation', q.plant_id, docDate);
    const lines = [];
    let held = false;
    for (const l of q.lines) {
      const it = await tx.item.findUniqueOrThrow({ where: { id: l.item_id } });
      const cs = l.cost_sheet_id ? await tx.cost_sheet.findUniqueOrThrow({ where: { id: l.cost_sheet_id } }) : null;
      const rate = l.rate_paise ?? cs?.unit_price_paise;
      if (!rate) fail('rate_required', `Give a rate or a cost sheet for ${it.code}`);
      if (cs) {
        const unitCost = BigInt((cs.result as any).unitCostPaise);
        const floor = (cs.input as any).marginFloorPercent;
        if (floor !== undefined && floor !== null && unitCost > 0n) {
          const marginPct = (Number(rate! - unitCost) / Number(unitCost)) * 100;
          if (marginPct < floor) held = true;
        }
        if (cs.margin_below_floor && rate === cs.unit_price_paise) held = true;
      }
      lines.push({ item_id: l.item_id, qty: dec(l.qty), uom: it.uom, rate_paise: rate!, gst_percent: it.gst_percent, delivery_date: d(l.delivery_date), cost_sheet_id: l.cost_sheet_id });
    }
    const total = lines.reduce((s, l) => s + mulQtyRate(num(l.qty), l.rate_paise), 0n);
    const quo = await tx.quotation.create({
      data: {
        company_id: companyId, plant_id: q.plant_id, doc_no: docNo, doc_date: docDate, customer_id: q.customer_id, enquiry_id: q.enquiry_id,
        valid_until: new Date(docDate.getTime() + (q.valid_days ?? 30) * 86400000), payment_terms: q.payment_terms, status: held ? 'held' : 'draft', total_paise: total,
        source_type: q.enquiry_id ? 'enquiry' : null, source_id: q.enquiry_id, created_by: actorId(), lines: { create: lines },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, 'quotation', quo.id, 'create', undefined, quo);
    if (held) {
      await this.approvals.request(tx, { companyId, plantId: q.plant_id, entityType: 'quotation', entityId: quo.id, docNo, valuePaise: total, roles: ['owner'], reason: 'Margin below floor' });
      await this.bus.emit(tx, { type: 'quotation.margin_below_floor', companyId, plantId: q.plant_id, entityType: 'quotation', entityId: quo.id, payload: { doc_no: docNo, total_paise: total.toString() } });
    }
    if (q.enquiry_id) await tx.enquiry.update({ where: { id: q.enquiry_id }, data: { status: 'quoted' } });
    return quo;
  }

  async sendQuotation(tx: Tx, quotationId: string) {
    const q = await tx.quotation.findUniqueOrThrow({ where: { id: quotationId } });
    if (q.status === 'held') fail('quotation_held', 'Quotation is held for margin approval');
    if (q.status !== 'draft') fail('quotation_state', `Quotation is ${q.status}`);
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: q.customer_id } });
    await tx.quotation.update({ where: { id: q.id }, data: { status: 'sent', sent_at: this.clock.now() } });
    await this.bus.emit(tx, {
      type: 'quotation.sent', companyId: q.company_id, plantId: q.plant_id, entityType: 'quotation', entityId: q.id,
      payload: { doc_no: q.doc_no, customer_name: cust.name, total_paise: q.total_paise.toString(), related: q.enquiry_id ? [{ type: 'enquiry', id: q.enquiry_id }] : [] },
    });
  }

  /** Capture the customer's PO and compare it line by line with the quotation. */
  async capturePo(tx: Tx, companyId: string, p: { customer_id: string; quotation_id?: string; po_no: string; po_date: string; payment_terms?: string; lines: Array<{ item_id: string; qty: number; rate_paise: bigint; gst_percent: number; delivery_date: string }> }) {
    let comparison: any[] = [];
    if (p.quotation_id) {
      const q = await tx.quotation.findUniqueOrThrow({ where: { id: p.quotation_id }, include: { lines: true } });
      if (q.customer_id !== p.customer_id) fail('wrong_customer', 'Quotation belongs to another customer');
      const tol = (await this.settings.find<{ rate_percent: number; qty_percent: number; delivery_days: number }>(companyId, 'sales.po_compare_tolerance', d(p.po_date), tx)) ?? { rate_percent: 0, qty_percent: 0, delivery_days: 0 };
      comparison = comparePoToQuote(
        q.lines.map((l) => ({ itemCode: l.item_id, qty: num(l.qty), ratePaise: l.rate_paise, taxPercent: num(l.gst_percent), deliveryDate: istDate(l.delivery_date), paymentTerms: q.payment_terms ?? undefined })),
        p.lines.map((l) => ({ itemCode: l.item_id, qty: l.qty, ratePaise: l.rate_paise, taxPercent: l.gst_percent, deliveryDate: l.delivery_date, paymentTerms: p.payment_terms })),
        { ratePercent: tol.rate_percent, qtyPercent: tol.qty_percent, deliveryDays: tol.delivery_days },
      );
    }
    const row = await tx.customer_po.create({
      data: { company_id: companyId, customer_id: p.customer_id, quotation_id: p.quotation_id, po_no: p.po_no, po_date: d(p.po_date), payment_terms: p.payment_terms, lines: big(p.lines), comparison: big(comparison), status: comparison.length ? 'mismatch' : 'matched' },
    });
    await this.bus.emit(tx, { type: 'customer_po.captured', companyId, entityType: 'customer_po', entityId: row.id, payload: { po_no: p.po_no, related: p.quotation_id ? [{ type: 'quotation', id: p.quotation_id }] : [] } });
    if (comparison.length) {
      await this.bus.emit(tx, { type: 'customer_po.mismatch', companyId, entityType: 'customer_po', entityId: row.id, payload: { po_no: p.po_no, mismatches: big(comparison) } });
    }
    return row;
  }

  /**
   * Sales order from a customer PO (and quotation): no retyping. Credit check at acceptance:
   * limit and overdue invoices; a block creates an approval for Accounts Head then Owner.
   */
  async createOrderFromPo(tx: Tx, companyId: string, customerPoId: string, plantId: string, overrideMismatch = false) {
    const cpo = await tx.customer_po.findUniqueOrThrow({ where: { id: customerPoId } });
    if (cpo.status === 'mismatch' && !overrideMismatch) fail('po_mismatch', 'Customer PO differs from the quotation; resolve the mismatch task first');
    const lines = cpo.lines as any[];
    const docDate = d(istDate(this.clock.now()));
    const docNo = await this.series.next(tx, companyId, 'sales_order', plantId, docDate);
    const items = await tx.item.findMany({ where: { id: { in: lines.map((l) => l.item_id) } } });
    const total = lines.reduce((s, l) => s + mulQtyRate(Number(l.qty), BigInt(l.rate_paise)), 0n);
    const so = await tx.sales_order.create({
      data: {
        company_id: companyId, plant_id: plantId, doc_no: docNo, doc_date: docDate, customer_id: cpo.customer_id, customer_po_id: cpo.id, quotation_id: cpo.quotation_id,
        payment_terms: cpo.payment_terms, total_paise: total, source_type: 'customer_po', source_id: cpo.id, created_by: actorId(),
        promised_date: d(lines.map((l) => l.delivery_date).sort()[lines.length - 1]),
        lines: { create: lines.map((l) => ({ item_id: l.item_id, qty: dec(Number(l.qty)), uom: items.find((i) => i.id === l.item_id)!.uom, rate_paise: BigInt(l.rate_paise), gst_percent: dec(Number(l.gst_percent)), delivery_date: d(l.delivery_date) })) },
      },
      include: { lines: true },
    });
    await tx.customer_po.update({ where: { id: cpo.id }, data: { status: 'accepted' } });
    if (cpo.quotation_id) {
      const q = await tx.quotation.update({ where: { id: cpo.quotation_id }, data: { status: 'won' } });
      if (q.enquiry_id) await tx.enquiry.update({ where: { id: q.enquiry_id }, data: { status: 'won' } });
    }
    await this.audit.record(tx, 'sales_order', so.id, 'create', undefined, so);
    return this.accept(tx, so.id);
  }

  async creditExposure(tx: Tx, customerId: string, today: Date) {
    const inv = await tx.invoice.findMany({ where: { customer_id: customerId, status: 'saved' } });
    const outstanding = inv.reduce((s, i) => s + (i.doc_type === 'CRN' ? -1n : 1n) * (i.total_paise - i.received_paise), 0n);
    const overdue = inv.filter((i) => i.doc_type !== 'CRN' && i.due_date < today && i.total_paise > i.received_paise);
    const openOrders = await tx.sales_order.findMany({ where: { customer_id: customerId, status: { in: ['accepted', 'in_production', 'ready', 'partially_dispatched'] } }, include: { lines: true } });
    const orderValue = openOrders.reduce((s, o) => s + o.lines.reduce((a, l) => a + mulQtyRate(num(l.qty) - num(l.dispatched_qty), l.rate_paise), 0n), 0n);
    return { outstanding, overdueCount: overdue.length, overduePaise: overdue.reduce((s, i) => s + i.total_paise - i.received_paise, 0n), openOrderPaise: orderValue };
  }

  async accept(tx: Tx, soId: string) {
    const so = await tx.sales_order.findUniqueOrThrow({ where: { id: soId } });
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: so.customer_id } });
    const exp = await this.creditExposure(tx, cust.id, this.clock.now());
    const overLimit = cust.credit_limit_paise > 0n && exp.outstanding + exp.openOrderPaise + so.total_paise > cust.credit_limit_paise;
    if (overLimit || exp.overdueCount > 0) {
      await tx.sales_order.update({ where: { id: soId }, data: { status: 'credit_hold' } });
      const reason = overLimit ? 'Over credit limit' : `${exp.overdueCount} overdue invoice(s)`;
      await this.approvals.request(tx, { companyId: so.company_id, plantId: so.plant_id, entityType: 'sales_order', entityId: so.id, docNo: so.doc_no, valuePaise: so.total_paise, roles: ['accounts_head', 'owner'], reason });
      await this.bus.emit(tx, { type: 'sales_order.credit_blocked', companyId: so.company_id, plantId: so.plant_id, entityType: 'sales_order', entityId: so.id, payload: { doc_no: so.doc_no, customer_name: cust.name, reason, total_paise: so.total_paise.toString(), outstanding_paise: exp.outstanding.toString() } });
      return tx.sales_order.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
    }
    return this.finishAccept(tx, soId);
  }

  async finishAccept(tx: Tx, soId: string) {
    const so = await tx.sales_order.update({ where: { id: soId }, data: { status: 'accepted' }, include: { lines: true } });
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: so.customer_id } });
    await this.bus.emit(tx, {
      type: 'sales_order.accepted', companyId: so.company_id, plantId: so.plant_id, entityType: 'sales_order', entityId: so.id,
      payload: { doc_no: so.doc_no, customer_name: cust.name, total_paise: so.total_paise.toString(), promised_date: so.promised_date?.toISOString().slice(0, 10), related: so.customer_po_id ? [{ type: 'customer_po', id: so.customer_po_id }] : [] },
    });
    return so;
  }

  /** Order tracking timeline: every event on the order and its downstream documents. */
  async timeline(soId: string) {
    const so = await this.prisma.sales_order.findUniqueOrThrow({ where: { id: soId }, include: { lines: true } });
    const wos = await this.prisma.work_order.findMany({ where: { sales_order_id: soId } });
    const invs = await this.prisma.invoice.findMany({ where: { sales_order_id: soId } });
    const ids = [so.id, ...wos.map((w) => w.id), ...invs.map((i) => i.id)];
    const events = await this.prisma.outbox_event.findMany({ where: { entity_id: { in: ids } }, orderBy: { occurred_at: 'asc' } });
    return { order: so, work_orders: wos, invoices: invs, events };
  }
}
