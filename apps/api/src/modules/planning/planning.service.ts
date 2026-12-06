import { Injectable, OnModuleInit } from '@nestjs/common';
import { canPlace, capacityLoad, promisedDate, runMrp, MrpItem, LotSizing } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { d, dec, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { StockService } from '../stores/stock.service';
import { PurchaseService } from '../purchase/purchase.service';
import { ProductionService } from '../production/production.service';
import { runAsSystem } from '../../common/context';

/**
 * Planning / PPC (SPEC §8.4): regenerative MRP on accepted orders (and nightly), planned
 * orders converted to draft work orders and MRP indents, capacity load and a finite
 * scheduling board that refuses double-booking.
 */
@Injectable()
export class PlanningService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly stock: StockService,
    private readonly purchase: PurchaseService,
    private readonly production: ProductionService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    // sales_order.accepted triggers MRP and drafts work orders (SPEC §8.1).
    this.bus.subscribe('planning.mrp_on_order', 'sales_order.accepted', async (e, tx) => {
      await runAsSystem(e.company_id, () => this.runMrp(tx, e.company_id, e.plant_id!, 'order_accepted', e.entity_id));
    });
  }

  async runMrp(tx: Tx, companyId: string, plantId: string, trigger: string, triggerRef?: string) {
    const today = istDate(this.clock.now());
    const run = await tx.mrp_run.create({ data: { company_id: companyId, plant_id: plantId, trigger } });
    const items = await tx.item.findMany({ where: { company_id: companyId, active: true } });
    const byId = new Map(items.map((i) => [i.id, i]));
    const boms = await tx.bom.findMany({ where: { company_id: companyId, status: 'released' }, include: { lines: true } });
    const soLines = await tx.sales_order_line.findMany({ where: { sales_order: { company_id: companyId, plant_id: plantId, status: { in: ['accepted', 'in_production'] } } }, include: { sales_order: true } });
    // Demand already covered by a work order is not planned again.
    const existingWos = await tx.work_order.findMany({ where: { company_id: companyId, plant_id: plantId, status: { in: ['draft', 'released', 'in_progress', 'completed'] } } });
    const demands = soLines
      .filter((l) => !existingWos.some((w) => w.sales_order_line_id === l.id))
      .map((l) => ({ item: l.item_id, qty: num(l.qty) - num(l.dispatched_qty), dueDate: istDate(l.delivery_date), sourceRef: `${l.sales_order.doc_no}:${l.id}` }))
      .filter((x) => x.qty > 0);
    const onHand: Record<string, number> = {};
    const whs = await tx.warehouse.findMany({ where: { plant_id: plantId, kind: { in: ['stores', 'fg', 'qc_hold'] } } });
    for (const it of items) {
      let q = 0;
      for (const w of whs) q += await this.stock.onHand(tx, it.id, w.id);
      onHand[it.id] = q;
    }
    const reservedRows = await tx.stock_reservation.findMany({ where: { company_id: companyId, status: 'active' } });
    const reserved: Record<string, number> = {};
    for (const r of reservedRows) reserved[r.item_id] = (reserved[r.item_id] ?? 0) + num(r.qty);
    // Materials still to be issued to open work orders are reserved.
    const openMats = await tx.work_order_material.findMany({ where: { work_order: { company_id: companyId, plant_id: plantId, status: { in: ['draft', 'released', 'in_progress'] } } } });
    for (const m of openMats) reserved[m.item_id] = (reserved[m.item_id] ?? 0) + Math.max(0, num(m.required_qty) - num(m.issued_qty));
    const poLines = await tx.po_line.findMany({ where: { po: { company_id: companyId, plant_id: plantId, status: { in: ['approved', 'sent', 'acknowledged', 'partially_received', 'pending_approval'] } } } });
    const scheduledReceipts = [
      ...poLines.map((p) => ({ item: p.item_id, qty: num(p.qty) - num(p.received_qty), dueDate: istDate(p.due_date), sourceRef: p.po_id })),
      ...existingWos.filter((w) => w.status !== 'completed').map((w) => ({ item: w.item_id, qty: num(w.qty) - num(w.good_qty), dueDate: istDate(w.planned_end ?? w.doc_date), sourceRef: w.doc_no })),
    ].filter((r) => r.qty > 0);
    // Open indents not yet ordered also count as supply.
    const openIndents = await tx.indent_line.findMany({ where: { indent: { company_id: companyId, plant_id: plantId, status: { in: ['pending_approval', 'approved'] } } }, include: { indent: true } });
    for (const il of openIndents) scheduledReceipts.push({ item: il.item_id, qty: num(il.qty) - num(il.ordered_qty), dueDate: istDate(il.indent.required_by ?? il.indent.doc_date), sourceRef: il.indent.doc_no });

    const mrpItems: MrpItem[] = items.map((i) => ({ code: i.id, leadTimeDays: i.lead_time_days, lotSizing: i.lot_sizing as unknown as LotSizing, safetyStock: num(i.safety_stock), makeOrBuy: i.make_or_buy as any }));
    const result = runMrp({
      items: mrpItems,
      boms: boms.map((b) => ({ parent: b.item_id, lines: b.lines.filter((l) => l.line_kind !== 'by_product').map((l) => ({ child: l.child_item_id, qtyPer: num(l.qty) / num(b.base_qty), scrapPercent: num(l.scrap_percent) })) })),
      demands, onHand, reserved, scheduledReceipts, today,
    });

    const created = { work_orders: [] as string[], indents: [] as string[] };
    for (const po of result.plannedOrders) {
      await tx.planned_order.create({ data: { company_id: companyId, mrp_run_id: run.id, item_id: po.item, kind: po.kind, qty: dec(po.qty), start_date: d(po.startDate), due_date: d(po.dueDate), pegged_to: po.peggedTo } });
    }
    // Draft work orders for make items pegged to sales order lines; indents for buy / job-work items.
    for (const po of result.plannedOrders.filter((p) => p.kind === 'work_order')) {
      const peg = po.peggedTo.find((p) => p.includes(':'));
      const soLineId = peg?.split(':')[1];
      const soLine = soLineId ? soLines.find((l) => l.id === soLineId) : undefined;
      const wo = await this.production.createWorkOrder(tx, companyId, { plant_id: plantId, item_id: po.item, qty: po.qty, planned_start: po.startDate, planned_end: po.dueDate, sales_order_id: soLine?.sales_order_id, sales_order_line_id: soLine?.id, source_type: 'mrp_run', source_id: run.id });
      created.work_orders.push(wo.doc_no);
    }
    const buys = result.plannedOrders.filter((p) => p.kind !== 'work_order');
    if (buys.length) {
      const indent = await this.purchase.createIndent(tx, companyId, {
        plant_id: plantId, doc_date: today, origin: 'mrp', source_type: 'mrp_run', source_id: run.id,
        required_by: buys.map((b) => b.dueDate).sort()[0],
        lines: buys.map((b) => ({ item_id: b.item, qty: b.qty, uom: byId.get(b.item)!.uom })),
      });
      created.indents.push(indent.doc_no);
    }
    const summary = {
      planned_orders: result.plannedOrders.length,
      shortages: result.shortages.map((s) => ({ ...s, item_code: byId.get(s.item)?.code })),
      exceptions: result.exceptions.map((x) => ({ ...x, item_code: byId.get(x.item)?.code })),
      created,
    };
    await tx.mrp_run.update({ where: { id: run.id }, data: { status: 'completed', progress: 100, completed_at: this.clock.now(), result: summary as any } });
    await this.bus.emit(tx, { type: 'mrp.run_completed', companyId, plantId, entityType: 'mrp_run', entityId: run.id, payload: { trigger, trigger_ref: triggerRef, ...summary } });
    for (const s of result.shortages.filter((x) => x.late)) {
      const soLine = soLines.find((l) => demands.find((dm) => dm.item === l.item_id));
      if (soLine) await this.bus.emit(tx, { type: 'sales_order.delivery_at_risk', companyId, plantId, entityType: 'sales_order', entityId: soLine.sales_order_id, payload: { doc_no: soLine.sales_order.doc_no, item_code: byId.get(s.item)?.code, short_qty: s.qty, first_short_date: s.firstShortDate } });
    }
    return { run_id: run.id, ...summary };
  }

  async capacity(companyId: string, plantId: string, from: Date, to: Date) {
    const cards = await this.prisma.job_card.findMany({ where: { company_id: companyId, plant_id: plantId, status: { in: ['pending', 'ready', 'running', 'paused'] }, is_outside: false, planned_start: { gte: from, lte: to } } });
    const wcs = await this.prisma.work_centre.findMany({ where: { company_id: companyId, plant_id: plantId } });
    return capacityLoad(
      cards.map((c) => ({ workCentre: wcs.find((w) => w.id === c.work_centre_id)?.code ?? c.work_centre_id, setupMinutes: num(c.setup_minutes), cycleMinutes: num(c.cycle_minutes), qty: num(c.planned_qty) - num(c.good_qty), date: istDate(c.planned_start ?? from) })),
      Object.fromEntries(wcs.map((w) => [w.code, w.available_minutes_per_day])),
    );
  }

  async board(companyId: string, plantId: string, from: Date, to: Date) {
    const machines = await this.prisma.machine.findMany({ where: { company_id: companyId, plant_id: plantId }, orderBy: { code: 'asc' } });
    const slots = await this.prisma.schedule_slot.findMany({ where: { company_id: companyId, machine_id: { in: machines.map((m) => m.id) }, end_at: { gte: from }, start_at: { lte: to } }, orderBy: { start_at: 'asc' } });
    const cards = await this.prisma.job_card.findMany({ where: { id: { in: slots.map((s) => s.job_card_id!).filter(Boolean) } }, include: { work_order: { select: { doc_no: true, sales_order_id: true } } } });
    return { machines, slots: slots.map((s) => ({ ...s, job_card: cards.find((c) => c.id === s.job_card_id) })) };
  }

  /**
   * Place or move a job card on a machine. Double-booking is refused (SPEC §8.4 accept);
   * moving the last operation recalculates the order's promised date.
   */
  async schedule(tx: Tx, companyId: string, p: { job_card_id: string; machine_id: string; start_at: Date }) {
    const jc = await tx.job_card.findUniqueOrThrow({ where: { id: p.job_card_id }, include: { work_order: true } });
    const minutes = num(jc.setup_minutes) + num(jc.cycle_minutes) * (num(jc.planned_qty) - num(jc.good_qty));
    const end = new Date(p.start_at.getTime() + Math.max(1, Math.ceil(minutes)) * 60000);
    const existing = await tx.schedule_slot.findMany({ where: { machine_id: p.machine_id, NOT: { job_card_id: jc.id } } });
    const check = canPlace(existing.map((s) => ({ id: s.id, machine: s.machine_id, start: s.start_at, end: s.end_at })), { id: 'new', machine: p.machine_id, start: p.start_at, end });
    if (!check.ok) fail('double_booked', 'Machine is already booked in that window', 'start_at');
    await tx.schedule_slot.deleteMany({ where: { job_card_id: jc.id } });
    const slot = await tx.schedule_slot.create({ data: { company_id: companyId, machine_id: p.machine_id, job_card_id: jc.id, kind: 'job', start_at: p.start_at, end_at: end } });
    await tx.job_card.update({ where: { id: jc.id }, data: { machine_id: p.machine_id, planned_start: p.start_at, planned_end: end } });
    let newPromise: string | null = null;
    const lastSeq = await tx.job_card.findFirst({ where: { work_order_id: jc.work_order_id }, orderBy: { seq: 'desc' } });
    if (lastSeq?.id === jc.id && jc.work_order.sales_order_id) {
      newPromise = promisedDate(end, 1);
      const so = await tx.sales_order.update({ where: { id: jc.work_order.sales_order_id }, data: { promised_date: d(newPromise) } });
      const lines = await tx.sales_order_line.findMany({ where: { sales_order_id: so.id } });
      const atRisk = lines.some((l) => istDate(l.delivery_date) < newPromise!);
      await tx.sales_order.update({ where: { id: so.id }, data: { at_risk: atRisk } });
      if (atRisk) await this.bus.emit(tx, { type: 'sales_order.delivery_at_risk', companyId, plantId: so.plant_id, entityType: 'sales_order', entityId: so.id, payload: { doc_no: so.doc_no, promised_date: newPromise } });
    }
    await this.bus.emit(tx, { type: 'schedule.slot_moved', companyId, plantId: jc.plant_id, entityType: 'job_card', entityId: jc.id, payload: { doc_no: jc.doc_no, machine_id: p.machine_id, start_at: p.start_at.toISOString(), promised_date: newPromise } });
    return { slot, promised_date: newPromise };
  }
}
