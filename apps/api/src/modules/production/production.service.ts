import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { computeCostSheet } from '@mahisys/domain';
import { SalesService } from '../sales/sales.service';
import { randomBytes } from 'crypto';
import { computeOee, mulQtyRate, roundHalfUp } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { PostingService } from '../accounts/posting.service';
import { StockService } from '../stores/stock.service';
import { StoresService } from '../stores/stores.service';

import { addCost, wipOf, ZERO_COST } from './cost';
export { addCost, wipOf };

/**
 * Production and shop floor (SPEC §8.7): work orders, job cards with QR, operator entries
 * (idempotent for the offline queue), downtime with reason routing, WIP postings,
 * finished-goods receipt into QC hold, work-order close with variance, OEE.
 */
@Injectable()
export class ProductionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly clock: Clock,
    private readonly moduleRef: ModuleRef,
  ) {}

  async createWorkOrder(tx: Tx, companyId: string, p: { plant_id: string; item_id: string; qty: number; planned_start?: string; planned_end?: string; sales_order_id?: string; sales_order_line_id?: string; source_type?: string; source_id?: string }) {
    const item = await tx.item.findUniqueOrThrow({ where: { id: p.item_id } });
    const bom = await tx.bom.findFirst({ where: { item_id: item.id, status: 'released' }, include: { lines: true } });
    const routing = await tx.routing.findFirst({ where: { item_id: item.id, status: 'released' } });
    const docDate = d(istDate(this.clock.now()));
    const docNo = await this.series.next(tx, companyId, 'work_order', p.plant_id, docDate);
    const standardBreakdown = await this.standardBreakdown(tx, companyId, item.id, p.qty);
    const wo = await tx.work_order.create({
      data: {
        company_id: companyId, plant_id: p.plant_id, doc_no: docNo, doc_date: docDate, item_id: item.id, qty: dec(p.qty), uom: item.uom, bom_id: bom?.id, routing_id: routing?.id,
        sales_order_id: p.sales_order_id, sales_order_line_id: p.sales_order_line_id, planned_start: p.planned_start ? d(p.planned_start) : null, planned_end: p.planned_end ? d(p.planned_end) : null,
        standard_cost_paise: mulQtyRate(p.qty, item.standard_cost_paise), actual_cost: ZERO_COST as any, standard_breakdown: standardBreakdown, source_type: p.source_type ?? (p.sales_order_id ? 'sales_order' : null), source_id: p.source_id ?? p.sales_order_id, created_by: actorId(),
        materials: { create: (bom?.lines ?? []).filter((l) => l.line_kind !== 'by_product' && l.line_kind !== 'jobwork').map((l) => ({ item_id: l.child_item_id, required_qty: dec((p.qty * num(l.qty) * (1 + num(l.scrap_percent) / 100)) / num(bom!.base_qty)), uom: l.uom })) },
      },
      include: { materials: true },
    });
    await this.audit.record(tx, 'work_order', wo.id, 'create', undefined, wo);
    await this.bus.emit(tx, { type: 'work_order.drafted', companyId, plantId: p.plant_id, entityType: 'work_order', entityId: wo.id, payload: { doc_no: docNo, item_code: item.code, qty: p.qty, related: p.sales_order_id ? [{ type: 'sales_order', id: p.sales_order_id }] : [] } });
    return wo;
  }

  /**
   * Standard cost per element at the time the work order is created, from the released BOM, routing and
   * work-centre rates (the same cost sheet estimation uses). Compared element by element with actual cost.
   */
  async standardBreakdown(tx: Tx, companyId: string, itemId: string, qty: number): Promise<Record<string, string>> {
    try {
      const sales = this.moduleRef.get(SalesService, { strict: false });
      const input = await sales.buildCostInput(tx, companyId, itemId, qty, { packingPerUnitPaise: 0n, freightPerUnitPaise: 0n, marginPercent: 0 });
      const t = computeCostSheet(input).totals;
      const out = { material: t.material, machine: t.machine, labour: t.labour, jobwork: t.jobWork, overhead: t.overhead };
      const total = Object.values(out).reduce((a, b) => a + b, 0n);
      return Object.fromEntries([...Object.entries(out), ['total', total]].map(([k, v]) => [k, v.toString()]));
    } catch {
      return {};
    }
  }

  /** Release: job cards with QR for every routing operation, issue list to stores (SPEC §11 B). */
  async release(tx: Tx, woId: string) {
    let wo = await tx.work_order.findUniqueOrThrow({ where: { id: woId }, include: { materials: true } });
    if (wo.status !== 'draft') fail('wo_state', `Work order ${wo.doc_no} is already ${wo.status}`);
    if (!wo.routing_id || !wo.bom_id) {
      // A draft made before the BOM/routing were released picks up the released ones now.
      const routing = wo.routing_id ? null : await tx.routing.findFirst({ where: { item_id: wo.item_id, status: 'released' } });
      const bom = wo.bom_id ? null : await tx.bom.findFirst({ where: { item_id: wo.item_id, status: 'released' }, include: { lines: true } });
      if (routing || bom) {
        if (bom && !wo.materials.length) {
          await tx.work_order_material.createMany({
            data: bom.lines.filter((l) => l.line_kind !== 'by_product' && l.line_kind !== 'jobwork').map((l) => ({ work_order_id: wo.id, item_id: l.child_item_id, required_qty: dec((num(wo.qty) * num(l.qty) * (1 + num(l.scrap_percent) / 100)) / num(bom.base_qty)), uom: l.uom })),
          });
        }
        wo = await tx.work_order.update({ where: { id: wo.id }, data: { routing_id: routing?.id ?? wo.routing_id, bom_id: bom?.id ?? wo.bom_id }, include: { materials: true } });
      }
    }
    if (!wo.routing_id) fail('no_routing', 'This item has no released routing. Open the item in Engineering, add the routing, then press Release again.');
    const ops = await tx.routing_operation.findMany({ where: { routing_id: wo.routing_id! }, orderBy: { seq: 'asc' } });
    const drawing = await tx.drawing_revision.findFirst({ where: { status: 'released', drawing: { item_id: wo.item_id } } });
    for (const [i, o] of ops.entries()) {
      // Default machine: the first machine of the work centre (planner may move it on the board).
      const defMachine = o.is_outside ? null : await tx.machine.findFirst({ where: { work_centre_id: o.work_centre_id, status: { not: 'down' } }, orderBy: { code: 'asc' } });
      const jcNo = await this.series.next(tx, wo.company_id, 'job_card', wo.plant_id, wo.doc_date);
      await tx.job_card.create({
        data: {
          company_id: wo.company_id, plant_id: wo.plant_id, doc_no: jcNo, work_order_id: wo.id, seq: o.seq, operation_name: o.name, work_centre_id: o.work_centre_id,
          machine_id: defMachine?.id ?? null, is_outside: o.is_outside, is_inspection_point: o.is_inspection_point, planned_qty: wo.qty, setup_minutes: o.setup_minutes, cycle_minutes: o.cycle_minutes,
          status: i === 0 ? 'ready' : 'pending', drawing_revision_id: drawing?.id, qr_token: randomBytes(12).toString('base64url'),
        },
      });
    }
    const r = await tx.work_order.update({ where: { id: woId }, data: { status: 'released' } });
    const item = await tx.item.findUniqueOrThrow({ where: { id: wo.item_id } });
    await this.bus.emit(tx, {
      type: 'work_order.released', companyId: wo.company_id, plantId: wo.plant_id, entityType: 'work_order', entityId: wo.id,
      payload: { doc_no: wo.doc_no, item_code: item.code, qty: num(wo.qty), materials: wo.materials.map((m) => ({ item_id: m.item_id, qty: num(m.required_qty) })), planned_start: wo.planned_start?.toISOString().slice(0, 10) },
    });
    return r;
  }

  /** Job card for the operator screen: always shows the released drawing (SPEC §8.3 accept). */
  async jobCardByQr(token: string) {
    const jc = await this.prisma.job_card.findUniqueOrThrow({ where: { qr_token: token }, include: { work_order: true } });
    const item = await this.prisma.item.findUniqueOrThrow({ where: { id: jc.work_order.item_id } });
    const drawing = await this.prisma.drawing_revision.findFirst({ where: { status: 'released', drawing: { item_id: item.id } }, include: { drawing: true } });
    return { job_card: jc, item: { code: item.code, name: item.name, uom: item.uom }, drawing: drawing ? { number: drawing.drawing.number, revision: drawing.revision, file_id: drawing.file_id } : null };
  }

  async start(tx: Tx, jobCardId: string, machineId?: string) {
    const jc = await tx.job_card.findUniqueOrThrow({ where: { id: jobCardId }, include: { work_order: true } });
    if (!['ready', 'paused'].includes(jc.status)) fail('jc_state', `Job card ${jc.doc_no} is ${jc.status}`);
    if (jc.is_outside) fail('outside_op', 'Outside operations run on a job-work challan');
    const r = await tx.job_card.update({ where: { id: jobCardId }, data: { status: 'running', machine_id: machineId ?? jc.machine_id, actual_start: jc.actual_start ?? this.clock.now() } });
    if (jc.work_order.status === 'released') await tx.work_order.update({ where: { id: jc.work_order_id }, data: { status: 'in_progress' } });
    await this.bus.emit(tx, { type: 'job_card.started', companyId: jc.company_id, plantId: jc.plant_id, entityType: 'job_card', entityId: jc.id, payload: { doc_no: jc.doc_no, wo: jc.work_order.doc_no, related: [{ type: 'work_order', id: jc.work_order_id }] } });
    return r;
  }

  async pause(tx: Tx, jobCardId: string) {
    const jc = await tx.job_card.update({ where: { id: jobCardId }, data: { status: 'paused' } });
    await this.bus.emit(tx, { type: 'job_card.paused', companyId: jc.company_id, plantId: jc.plant_id, entityType: 'job_card', entityId: jc.id, payload: { doc_no: jc.doc_no } });
    return jc;
  }

  /**
   * Production entry from the operator screen. `client_entry_id` makes offline-queue replays
   * idempotent. Posts machine + labour absorption into WIP; rejects above the item limit
   * raise an NCR; scrap is booked out of WIP; completing the op moves the job on.
   */
  async recordEntry(tx: Tx, companyId: string, p: { job_card_id: string; client_entry_id?: string; operator_id?: string; machine_id?: string; start_at: Date; end_at: Date; good_qty: number; rework_qty?: number; reject_qty?: number; reject_reason?: string; complete?: boolean }) {
    if (p.client_entry_id) {
      const dup = await tx.production_entry.findUnique({ where: { client_entry_id: p.client_entry_id } });
      if (dup) return { entry: dup, duplicate: true };
    }
    const jc = await tx.job_card.findUniqueOrThrow({ where: { id: p.job_card_id }, include: { work_order: true } });
    if (jc.is_outside) fail('outside_op', 'Outside operations are received on the job-work challan');
    if (!['running', 'ready', 'paused'].includes(jc.status)) fail('jc_state', `Job card ${jc.doc_no} is ${jc.status}`);
    const rejects = p.reject_qty ?? 0;
    const done = num(jc.good_qty) + num(jc.reject_qty) + p.good_qty + rejects;
    // Input to this op = previous op's good qty (or WO qty for the first op).
    const prev = await tx.job_card.findFirst({ where: { work_order_id: jc.work_order_id, seq: { lt: jc.seq } }, orderBy: { seq: 'desc' } });
    const input = prev ? num(prev.good_qty) : num(jc.planned_qty);
    if (done > input + 1e-6) fail('qty_exceeds', `Only ${input} pieces available at this operation (${done} entered)`, 'good_qty');
    const entry = await tx.production_entry.create({
      data: { company_id: companyId, job_card_id: jc.id, operator_id: p.operator_id, machine_id: p.machine_id ?? jc.machine_id, start_at: p.start_at, end_at: p.end_at, good_qty: dec(p.good_qty), rework_qty: dec(p.rework_qty ?? 0), reject_qty: dec(rejects), reject_reason: p.reject_reason, client_entry_id: p.client_entry_id },
    });
    const minutes = Math.max(0, (p.end_at.getTime() - p.start_at.getTime()) / 60000);
    const wc = await tx.work_centre.findUniqueOrThrow({ where: { id: jc.work_centre_id } });
    const machinePaise = roundHalfUp(wc.hourly_rate_paise * BigInt(Math.round(minutes * 100)), 6000n);
    const labourPaise = roundHalfUp(wc.labour_rate_paise * BigInt(Math.round(minutes * 100)), 6000n);
    let cost: any = jc.work_order.actual_cost;
    if (machinePaise + labourPaise > 0n) {
      await this.posting.post(tx, { companyId, plantId: jc.plant_id, docDate: d(istDate(p.end_at)), idempotencySuffix: entry.id, narration: `${jc.doc_no} ${minutes.toFixed(0)} min`, event: { type: 'production_absorption', sourceType: 'production_entry', sourceId: entry.id, machinePaise, labourPaise } });
      cost = addCost(addCost(cost, 'machine', machinePaise), 'labour', labourPaise);
    }
    // Scrap: rejects at this op leave WIP at the average WIP cost per piece still in process.
    if (rejects > 0) {
      const wip = wipOf(cost);
      const inProcess = num(jc.work_order.qty) - num(jc.work_order.rejected_qty);
      const scrapValue = inProcess > 0 ? roundHalfUp(wip * BigInt(Math.round(rejects * 10000)), BigInt(Math.round(inProcess * 10000))) : 0n;
      if (scrapValue > 0n) {
        await this.posting.post(tx, { companyId, plantId: jc.plant_id, docDate: d(istDate(p.end_at)), idempotencySuffix: `scrap:${entry.id}`, event: { type: 'scrap_booked', sourceType: 'production_entry', sourceId: entry.id, valuePaise: scrapValue } });
        cost = addCost(cost, 'scrap', scrapValue);
      }
      await tx.work_order.update({ where: { id: jc.work_order_id }, data: { rejected_qty: dec(num(jc.work_order.rejected_qty) + rejects) } });
    }
    await tx.work_order.update({ where: { id: jc.work_order_id }, data: { actual_cost: cost } });
    const updated = await tx.job_card.update({ where: { id: jc.id }, data: { good_qty: dec(num(jc.good_qty) + p.good_qty), rework_qty: dec(num(jc.rework_qty) + (p.rework_qty ?? 0)), reject_qty: dec(num(jc.reject_qty) + rejects), status: 'running', actual_start: jc.actual_start ?? p.start_at } });
    // Tool life counted from production entries
    await this.countToolLife(tx, companyId, p.machine_id ?? jc.machine_id, p.good_qty + rejects);
    if (rejects > 0) {
      const item = await tx.item.findUniqueOrThrow({ where: { id: jc.work_order.item_id } });
      const pctRej = (num(updated.reject_qty) / Math.max(1, num(updated.good_qty) + num(updated.reject_qty))) * 100;
      if (pctRej > num(item.rejection_limit_percent)) {
        const ncrNo = await this.series.next(tx, companyId, 'ncr', jc.plant_id, d(istDate(p.end_at)));
        const ncr = await tx.ncr.create({ data: { company_id: companyId, plant_id: jc.plant_id, doc_no: ncrNo, doc_date: d(istDate(p.end_at)), item_id: item.id, source_type: 'job_card', source_id: jc.id, qty: dec(rejects), defect: p.reject_reason ?? 'Rejection above limit', status: 'dispositioned', disposition: 'scrap' } });
        await this.bus.emit(tx, { type: 'job_card.rejection_above_limit', companyId, plantId: jc.plant_id, entityType: 'ncr', entityId: ncr.id, payload: { ncr_no: ncrNo, job_card: jc.doc_no, operation: jc.operation_name, reject_percent: Math.round(pctRej * 10) / 10, limit_percent: num(item.rejection_limit_percent) } });
      }
    }
    await this.bus.emit(tx, { type: 'production_entry.saved', companyId, plantId: jc.plant_id, entityType: 'job_card', entityId: jc.id, payload: { good: p.good_qty, reject: rejects, minutes } });
    const finished = p.complete || num(updated.good_qty) + num(updated.reject_qty) >= input - 1e-6;
    if (finished) await this.completeOperation(tx, jc.id, p.end_at);
    return { entry, duplicate: false };
  }

  private async countToolLife(tx: Tx, companyId: string, machineId: string | null | undefined, pieces: number) {
    if (!machineId || pieces <= 0) return;
    const machine = await tx.machine.findUnique({ where: { id: machineId } });
    const toolCode = (machine?.custom as any)?.mounted_tool;
    if (!toolCode) return;
    const tool = await tx.tool.findFirst({ where: { company_id: companyId, code: toolCode } });
    if (!tool) return;
    const used = tool.used_life + Math.round(pieces);
    await tx.tool.update({ where: { id: tool.id }, data: { used_life: used } });
    const warnAt = (tool.life_limit * tool.warn_percent) / 100;
    if (tool.used_life < warnAt && used >= warnAt) {
      await this.bus.emit(tx, { type: 'tool.near_life_limit', companyId, entityType: 'tool', entityId: tool.id, payload: { code: tool.code, used, limit: tool.life_limit } });
    }
  }

  /**
   * Completing an operation creates the next person's work: the next op becomes ready,
   * an outside op gets a job-work challan, the last op receives finished goods into QC hold
   * for final inspection (SPEC §8.7 automations).
   */
  async completeOperation(tx: Tx, jobCardId: string, at: Date) {
    const jc = await tx.job_card.update({ where: { id: jobCardId }, data: { status: 'completed', actual_end: at }, include: { work_order: true } });
    const next = await tx.job_card.findFirst({ where: { work_order_id: jc.work_order_id, seq: { gt: jc.seq } }, orderBy: { seq: 'asc' } });
    const base = { companyId: jc.company_id, plantId: jc.plant_id };
    if (next) {
      await tx.job_card.update({ where: { id: next.id }, data: { status: next.is_outside ? 'pending' : 'ready', planned_qty: jc.good_qty } });
      await this.bus.emit(tx, {
        ...base, type: 'job_card.completed', entityType: 'job_card', entityId: jc.id,
        payload: { doc_no: jc.doc_no, wo: jc.work_order.doc_no, good_qty: num(jc.good_qty), next_job_card_id: next.id, next_operation: next.operation_name, next_is_outside: next.is_outside, related: [{ type: 'job_card', id: jc.id }] },
      });
      if (next.is_outside) await this.bus.emit(tx, { ...base, type: 'job_card.outside_operation_reached', entityType: 'job_card', entityId: next.id, payload: { doc_no: next.doc_no, wo: jc.work_order.doc_no, qty: num(jc.good_qty), operation: next.operation_name } });
      else await this.bus.emit(tx, { ...base, type: 'job_card.ready', entityType: 'job_card', entityId: next.id, payload: { doc_no: next.doc_no, wo: jc.work_order.doc_no, operation: next.operation_name } });
      return;
    }
    await this.bus.emit(tx, { ...base, type: 'job_card.completed', entityType: 'job_card', entityId: jc.id, payload: { doc_no: jc.doc_no, wo: jc.work_order.doc_no, good_qty: num(jc.good_qty), last: true, related: [{ type: 'job_card', id: jc.id }] } });
    await this.receiveFinishedGoods(tx, jc.work_order_id, num(jc.good_qty), at);
  }

  /**
   * FG receipt from WIP into QC hold (lot on hold until final inspection). Valued at actual
   * WIP (default) or standard cost (setting per item via standard_cost_paise + company setting).
   */
  async receiveFinishedGoods(tx: Tx, woId: string, qty: number, at: Date) {
    const wo = await tx.work_order.findUniqueOrThrow({ where: { id: woId } });
    const item = await tx.item.findUniqueOrThrow({ where: { id: wo.item_id } });
    const hold = await this.stores.warehouseOfKind(tx, wo.plant_id, 'qc_hold');
    const issued = await tx.material_issue_line.findMany({ where: { issue: { work_order_id: wo.id } } });
    const lot = await tx.lot.create({ data: { company_id: wo.company_id, item_id: item.id, lot_no: `${wo.doc_no}-FG`, qc_status: 'hold', source_type: 'work_order', source_id: wo.id, parent_lot_ids: [...new Set(issued.map((i) => i.lot_id!).filter(Boolean))] } });
    const useStandard = item.standard_cost_paise > 0n && (item.custom as any)?.fg_valuation === 'standard';
    const value = useStandard ? mulQtyRate(qty, item.standard_cost_paise) : wipOf(wo.actual_cost);
    const docDate = d(istDate(at));
    await this.stock.receive(tx, { companyId: wo.company_id, docDate, refType: 'work_order', refId: wo.id, itemId: item.id, warehouseId: hold.id, lotId: lot.id, qty, valuePaise: value, idempotencyKey: `fg:${wo.id}` });
    if (value > 0n) await this.posting.post(tx, { companyId: wo.company_id, plantId: wo.plant_id, docDate, event: { type: 'fg_received', sourceType: 'work_order', sourceId: wo.id, valuePaise: value } });
    await tx.work_order.update({ where: { id: wo.id }, data: { fg_lot_id: lot.id, good_qty: dec(qty), actual_cost: addCost(wo.actual_cost, 'fg', value) } });
    await this.bus.emit(tx, { type: 'work_order.final_inspection_pending', companyId: wo.company_id, plantId: wo.plant_id, entityType: 'work_order', entityId: wo.id, payload: { doc_no: wo.doc_no, item_code: item.code, qty, lot_no: lot.lot_no } });
  }

  /** Close: remaining WIP is the variance (standard costing) and job cost is frozen. */
  async close(tx: Tx, woId: string) {
    const wo = await tx.work_order.findUniqueOrThrow({ where: { id: woId } });
    if (wo.status !== 'completed') fail('wo_state', 'Only completed work orders can be closed');
    const variance = wipOf(wo.actual_cost);
    if (variance !== 0n) {
      await this.posting.post(tx, { companyId: wo.company_id, plantId: wo.plant_id, docDate: d(istDate(this.clock.now())), event: { type: 'wo_close_variance', sourceType: 'work_order', sourceId: wo.id, variancePaise: variance } });
    }
    const cost = { ...(wo.actual_cost as any), variance: variance.toString(), standard: wo.standard_cost_paise.toString() };
    const r = await tx.work_order.update({ where: { id: woId }, data: { status: 'closed', actual_cost: cost } });
    await this.bus.emit(tx, { type: 'work_order.closed', companyId: wo.company_id, plantId: wo.plant_id, entityType: 'work_order', entityId: wo.id, payload: { doc_no: wo.doc_no, variance_paise: variance.toString() } });
    return r;
  }

  /** Downtime with reason codes; the reason routes the alert through workflow rules. */
  async downtime(tx: Tx, companyId: string, p: { machine_id: string; job_card_id?: string; reason_code: string; start_at: Date; end_at?: Date; note?: string; client_entry_id?: string }) {
    if (p.client_entry_id) {
      const dup = await tx.downtime_entry.findUnique({ where: { client_entry_id: p.client_entry_id } });
      if (dup) return dup;
    }
    const m = await tx.machine.findUniqueOrThrow({ where: { id: p.machine_id } });
    const row = await tx.downtime_entry.create({ data: { company_id: companyId, machine_id: m.id, job_card_id: p.job_card_id, reason_code: p.reason_code, start_at: p.start_at, end_at: p.end_at, note: p.note, client_entry_id: p.client_entry_id, created_by: actorId() } });
    if (!p.end_at) await tx.machine.update({ where: { id: m.id }, data: { status: p.reason_code === 'breakdown' ? 'down' : 'idle' } });
    await this.bus.emit(tx, { type: `downtime.${p.reason_code}`, companyId, plantId: m.plant_id, entityType: 'machine', entityId: m.id, payload: { machine_code: m.code, downtime_id: row.id, note: p.note ?? '', job_card_id: p.job_card_id } });
    return row;
  }

  async endDowntime(tx: Tx, downtimeId: string, at: Date) {
    const row = await tx.downtime_entry.update({ where: { id: downtimeId }, data: { end_at: at } });
    await tx.machine.update({ where: { id: row.machine_id }, data: { status: 'running' } });
    return row;
  }

  async oee(companyId: string, machineId: string, date: string) {
    const from = new Date(`${date}T00:00:00+05:30`);
    const to = new Date(from.getTime() + 86400000);
    const m = await this.prisma.machine.findUniqueOrThrow({ where: { id: machineId } });
    const wc = await this.prisma.work_centre.findUniqueOrThrow({ where: { id: m.work_centre_id } });
    const entries = await this.prisma.production_entry.findMany({ where: { company_id: companyId, machine_id: machineId, start_at: { gte: from, lt: to } } });
    const downs = await this.prisma.downtime_entry.findMany({ where: { machine_id: machineId, start_at: { gte: from, lt: to } } });
    const downtime = downs.reduce((s, x) => s + ((x.end_at ?? to).getTime() - x.start_at.getTime()) / 60000, 0);
    const cards = await this.prisma.job_card.findMany({ where: { id: { in: entries.map((e) => e.job_card_id) } } });
    const good = entries.reduce((s, e) => s + num(e.good_qty), 0);
    const total = entries.reduce((s, e) => s + num(e.good_qty) + num(e.reject_qty), 0);
    const ideal = total ? entries.reduce((s, e) => s + num(cards.find((c) => c.id === e.job_card_id)?.cycle_minutes) * (num(e.good_qty) + num(e.reject_qty)), 0) / total : 0;
    // Downtime can run past the planned window (machine still down); cap it at the plan.
    return computeOee({ plannedMinutes: wc.available_minutes_per_day, downtimeMinutes: Math.min(downtime, wc.available_minutes_per_day), idealCycleMinutes: ideal, totalCount: total, goodCount: good });
  }

  /** Shift-end report to Plant Head / Owner (event drives the notification rule). */
  async shiftEnd(tx: Tx, companyId: string, plantId: string, shiftCode: string, from: Date, to: Date) {
    const entries = await tx.production_entry.findMany({ where: { company_id: companyId, start_at: { gte: from, lt: to } } });
    const downs = await tx.downtime_entry.findMany({ where: { company_id: companyId, start_at: { gte: from, lt: to } } });
    const summary = { shift: shiftCode, good: entries.reduce((s, e) => s + num(e.good_qty), 0), rejected: entries.reduce((s, e) => s + num(e.reject_qty), 0), downtime_minutes: Math.round(downs.reduce((s, x) => s + ((x.end_at ?? to).getTime() - x.start_at.getTime()) / 60000, 0)) };
    await this.bus.emit(tx, { type: 'shift.ended', companyId, plantId, entityType: 'plant', entityId: plantId, payload: summary });
    return summary;
  }
}
