import { Injectable, OnModuleInit } from '@nestjs/common';
import { evaluateInspection, evaluateReading, InspectionReading, mulQtyRate, repeatDefect } from '@mahisys/domain';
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
import { PostingService } from '../accounts/posting.service';
import { StockService } from '../stores/stock.service';
import { StoresService } from '../stores/stores.service';
import { PurchaseService } from '../purchase/purchase.service';

export interface InspectionInput {
  ref_type: 'grn_line' | 'work_order';
  ref_id: string;
  doc_date: string;
  accepted_qty: number;
  rejected_qty: number;
  defect?: string;
  readings?: Array<{ char_id?: string; parameter: string; value?: number; ok?: boolean; instrument_id?: string }>;
}

const invKey = (type: string) => (type === 'bought_out' ? 'inventory_bought_out' : type === 'finished' || type === 'semi_finished' ? 'inventory_fg' : 'inventory_raw') as any;

/**
 * Quality (SPEC §8.9): inspection records with readings and auto pass/fail, lot release,
 * NCR with disposition (rework / scrap / return to vendor / use as is under deviation),
 * calibration block, repeat-defect CAPA suggestion.
 */
@Injectable()
export class QualityService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly approvals: ApprovalService,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly purchase: PurchaseService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.bus.subscribe('quality.deviation', 'approval.decided', async (e, tx) => {
      const p = e.payload as any;
      if (e.entity_type !== 'ncr' || p.final === 'pending') return;
      if (p.final === 'approved') await this.applyDisposition(tx, e.entity_id, 'use_as_is');
      else await tx.ncr.update({ where: { id: e.entity_id }, data: { status: 'open', disposition: null } });
    });
  }

  async inspect(tx: Tx, companyId: string, i: InspectionInput) {
    const docDate = d(i.doc_date);
    // Readings: an instrument past its calibration date cannot be used (SPEC §8.9).
    const readings: InspectionReading[] = [];
    for (const r of i.readings ?? []) {
      if (r.instrument_id) {
        const ins = await tx.instrument.findUniqueOrThrow({ where: { id: r.instrument_id } });
        if (ins.status !== 'active') fail('instrument_out_of_service', `Instrument ${ins.code} is out of service`, 'instrument_id');
        if (ins.calibration_due < docDate) fail('calibration_overdue', `Instrument ${ins.code} is past its calibration date and cannot be used`, 'instrument_id');
      }
      if (r.char_id) {
        const c = await tx.inspection_plan_char.findUniqueOrThrow({ where: { id: r.char_id } });
        readings.push({ characteristic: c.parameter, value: Number(r.value), spec: { nominal: num(c.nominal), lowerTol: num(c.lower_tol), upperTol: num(c.upper_tol) } });
      } else readings.push({ characteristic: r.parameter, ok: r.ok ?? true });
    }
    const evaluated = readings.length ? evaluateInspection(readings) : null;

    let item: any, lot: any, plantId: string, qty: number, stage: string, vendorId: string | null = null, ownerDoc = '';
    let holdWh: any;
    if (i.ref_type === 'grn_line') {
      const gl = await tx.grn_line.findUniqueOrThrow({ where: { id: i.ref_id }, include: { grn: true } });
      if (gl.qc_status !== 'hold') fail('not_on_hold', 'This GRN line is not waiting for inspection');
      item = await tx.item.findUniqueOrThrow({ where: { id: gl.item_id } });
      lot = await tx.lot.findUniqueOrThrow({ where: { id: gl.lot_id! } });
      plantId = gl.grn.plant_id; qty = num(gl.received_qty); stage = 'incoming'; vendorId = gl.grn.vendor_id; ownerDoc = gl.grn.doc_no;
      holdWh = await this.stores.warehouseOfKind(tx, plantId, 'qc_hold');
    } else {
      const wo = await tx.work_order.findUniqueOrThrow({ where: { id: i.ref_id } });
      if (!wo.fg_lot_id) fail('no_fg_lot', 'Work order has no finished lot awaiting final inspection');
      item = await tx.item.findUniqueOrThrow({ where: { id: wo.item_id } });
      lot = await tx.lot.findUniqueOrThrow({ where: { id: wo.fg_lot_id! } });
      if (lot.qc_status !== 'hold') fail('not_on_hold', 'Finished lot is not waiting for inspection');
      plantId = wo.plant_id; qty = await this.stock.onHand(tx, item.id, undefined, lot.id); stage = 'final'; ownerDoc = wo.doc_no;
      holdWh = await this.stores.warehouseOfKind(tx, plantId, 'qc_hold');
    }
    if (Math.abs(i.accepted_qty + i.rejected_qty - qty) > 1e-6) fail('qty_mismatch', `Accepted + rejected must equal ${qty}`, 'accepted_qty');
    if (evaluated?.result === 'fail' && i.rejected_qty === 0) fail('readings_failed', `Readings out of tolerance: ${evaluated.failed.join(', ')}. Reject the lot or raise a deviation.`);

    const docNo = await this.series.next(tx, companyId, 'inspection', plantId, docDate);
    const result = i.rejected_qty === 0 ? 'accepted' : i.accepted_qty === 0 ? 'rejected' : 'accepted';
    const rec = await tx.inspection_record.create({
      data: {
        company_id: companyId, plant_id: plantId, doc_no: docNo, doc_date: docDate, stage, item_id: item.id, lot_id: lot.id, ref_type: i.ref_type, ref_id: i.ref_id,
        qty: dec(qty), accepted_qty: dec(i.accepted_qty), rejected_qty: dec(i.rejected_qty), result: i.rejected_qty > 0 ? (i.accepted_qty > 0 ? 'accepted' : 'rejected') : 'accepted', inspector_id: actorId(),
        readings: { create: (i.readings ?? []).map((r, k) => ({ char_id: r.char_id, parameter: r.parameter, value: dec(r.value ?? (r.ok ? 1 : 0)), pass: 'value' in (readings[k] as any) ? evaluateReading(Number(r.value), (readings[k] as any).spec).result === 'pass' : !!r.ok, instrument_id: r.instrument_id })) },
      },
    });
    void result;
    // Bought-in parts and semi-finished parts (components for the next work order) go to Stores; finished goods go to FG.
    const target = stage === 'incoming' || item.type === 'semi_finished' ? await this.stores.warehouseOfKind(tx, plantId, 'stores') : await this.stores.warehouseOfKind(tx, plantId, 'fg');
    const rejectedWh = await this.stores.warehouseOfKind(tx, plantId, 'rejected');
    let ncr: any = null;
    if (i.accepted_qty > 0) {
      await this.stock.transfer(tx, { companyId, docDate, refType: 'inspection_record', refId: rec.id, itemId: item.id, warehouseId: holdWh.id, toWarehouseId: target.id, lotId: lot.id, qty: i.accepted_qty, allowBlockedLot: true, idempotencyKey: `insp:${rec.id}:acc` });
    }
    if (i.rejected_qty > 0) {
      const rejLot = i.accepted_qty > 0
        ? await tx.lot.create({ data: { company_id: companyId, item_id: item.id, lot_no: `${lot.lot_no}-R`, heat_no: lot.heat_no, qc_status: 'rejected', source_type: 'inspection_record', source_id: rec.id, parent_lot_ids: [lot.id] } })
        : lot;
      const moved = await this.stock.transfer(tx, { companyId, docDate, refType: 'inspection_record', refId: rec.id, itemId: item.id, warehouseId: holdWh.id, toWarehouseId: rejectedWh.id, lotId: lot.id, toLotId: rejLot.id, qty: i.rejected_qty, allowBlockedLot: true, idempotencyKey: `insp:${rec.id}:rej` });
      const ncrNo = await this.series.next(tx, companyId, 'ncr', plantId, docDate);
      ncr = await tx.ncr.create({ data: { company_id: companyId, plant_id: plantId, doc_no: ncrNo, doc_date: docDate, item_id: item.id, lot_id: rejLot.id, source_type: 'inspection_record', source_id: rec.id, vendor_id: vendorId, qty: dec(i.rejected_qty), defect: i.defect ?? evaluated?.failed.join(', ') ?? 'Rejected at inspection', cost_paise: moved.valuePaise, created_by: actorId() } });
      if (i.accepted_qty === 0) await tx.lot.update({ where: { id: lot.id }, data: { qc_status: 'rejected' } });
    }
    if (i.accepted_qty > 0) await tx.lot.update({ where: { id: lot.id }, data: { qc_status: 'accepted' } });
    if (i.ref_type === 'grn_line') {
      await tx.grn_line.update({ where: { id: i.ref_id }, data: { accepted_qty: dec(i.accepted_qty), rejected_qty: dec(i.rejected_qty), qc_status: i.accepted_qty > 0 ? 'accepted' : 'rejected' } });
      if (vendorId) await this.purchase.refreshVendorRating(tx, vendorId);
    } else {
      const wo = await tx.work_order.update({ where: { id: i.ref_id }, data: { status: 'completed', good_qty: dec(i.accepted_qty), rejected_qty: { increment: dec(i.rejected_qty) } } });
      await this.bus.emit(tx, { type: 'work_order.fg_released', companyId, plantId, entityType: 'work_order', entityId: wo.id, payload: { doc_no: wo.doc_no, qty: i.accepted_qty, lot_id: lot.id, sales_order_id: wo.sales_order_id } });
    }
    await this.audit.record(tx, 'inspection_record', rec.id, 'create', undefined, rec);
    const related = [{ type: i.ref_type, id: i.ref_id }, { type: 'lot', id: lot.id }];
    await this.bus.emit(tx, { type: 'inspection.saved', companyId, plantId, entityType: 'inspection_record', entityId: rec.id, payload: { doc_no: docNo, stage, item_code: item.code, accepted_qty: i.accepted_qty, rejected_qty: i.rejected_qty, owner_doc: ownerDoc, related } });
    if (ncr) {
      const vendor = vendorId ? await tx.vendor.findUnique({ where: { id: vendorId } }) : null;
      await this.bus.emit(tx, { type: 'inspection.rejected', companyId, plantId, entityType: 'ncr', entityId: ncr.id, payload: { ncr_no: ncr.doc_no, item_code: item.code, qty: i.rejected_qty, stage, vendor_name: vendor?.name, vendor_whatsapp: vendor?.whatsapp, value_paise: ncr.cost_paise.toString(), defect: ncr.defect } });
      await this.suggestCapa(tx, companyId, item.id, ncr.defect, docDate);
    }
    return { record: rec, ncr };
  }

  /** Repeat defect (same item + characteristic N times in a window) suggests a CAPA (settings). */
  private async suggestCapa(tx: Tx, companyId: string, itemId: string, defect: string, on: Date) {
    const cfg = (await this.settings.find<{ threshold: number; window_days: number }>(companyId, 'quality.repeat_defect', on, tx)) ?? { threshold: 3, window_days: 90 };
    const history = await tx.ncr.findMany({ where: { company_id: companyId, item_id: itemId } });
    const r = repeatDefect(history.map((h) => ({ item: h.item_id, characteristic: h.defect, date: istDate(h.doc_date) })) as any, { item: itemId, characteristic: defect }, cfg.threshold, cfg.window_days, istDate(on));
    if ((r as any).repeat ?? r) {
      await this.bus.emit(tx, { type: 'quality.repeat_defect', companyId, entityType: 'item', entityId: itemId, payload: { defect, count: history.filter((h) => h.defect === defect).length } });
    }
  }

  /**
   * Disposition of an NCR. A rejected lot cannot be issued or paid for without one (SPEC §8.9).
   * use_as_is needs approval (deviation); return_to_vendor drafts a debit-note / clears GRNI.
   */
  async disposition(tx: Tx, ncrId: string, disposition: 'rework' | 'scrap' | 'return_to_vendor' | 'use_as_is') {
    const ncr = await tx.ncr.findUniqueOrThrow({ where: { id: ncrId } });
    if (ncr.status !== 'open') fail('ncr_state', `NCR ${ncr.doc_no} is ${ncr.status}`);
    if (disposition === 'use_as_is') {
      await tx.ncr.update({ where: { id: ncrId }, data: { status: 'pending_approval', disposition } });
      await this.approvals.request(tx, { companyId: ncr.company_id, plantId: ncr.plant_id, entityType: 'ncr', entityId: ncr.id, docNo: ncr.doc_no, valuePaise: ncr.cost_paise, roles: ['quality_head'], reason: 'Accept under deviation' });
      return tx.ncr.findUniqueOrThrow({ where: { id: ncrId } });
    }
    return this.applyDisposition(tx, ncrId, disposition);
  }

  async applyDisposition(tx: Tx, ncrId: string, disposition: 'rework' | 'scrap' | 'return_to_vendor' | 'use_as_is') {
    const ncr = await tx.ncr.findUniqueOrThrow({ where: { id: ncrId } });
    const item = await tx.item.findUniqueOrThrow({ where: { id: ncr.item_id } });
    const rejectedWh = await this.stores.warehouseOfKind(tx, ncr.plant_id, 'rejected');
    const docDate = d(istDate(this.clock.now()));
    const qty = num(ncr.qty);
    if (disposition === 'return_to_vendor') {
      if (!ncr.vendor_id) fail('no_vendor', 'Only purchased material can go back to a vendor');
      const sle = await this.stock.issue(tx, { companyId: ncr.company_id, docDate, refType: 'ncr', refId: ncr.id, itemId: item.id, warehouseId: rejectedWh.id, lotId: ncr.lot_id, qty, allowBlockedLot: true, idempotencyKey: `ncr:${ncr.id}:rtv` });
      // Not yet billed: clear GRNI. (Billed lines would raise a debit note: purchase_return.)
      await this.posting.postKeyed(tx, { companyId: ncr.company_id, plantId: ncr.plant_id, docDate, sourceType: 'ncr', sourceId: ncr.id, eventName: 'return_to_vendor', narration: `Return to vendor ${ncr.doc_no}`, lines: [{ key: 'grni', debitPaise: sle.value_out_paise }, { key: invKey(item.type), creditPaise: sle.value_out_paise }] });
    } else if (disposition === 'scrap') {
      const sle = await this.stock.issue(tx, { companyId: ncr.company_id, docDate, refType: 'ncr', refId: ncr.id, itemId: item.id, warehouseId: rejectedWh.id, lotId: ncr.lot_id, qty, allowBlockedLot: true, idempotencyKey: `ncr:${ncr.id}:scrap` });
      await this.posting.postKeyed(tx, { companyId: ncr.company_id, plantId: ncr.plant_id, docDate, sourceType: 'ncr', sourceId: ncr.id, eventName: 'ncr_scrap', narration: `Scrap ${ncr.doc_no}`, lines: [{ key: 'scrap_loss', debitPaise: sle.value_out_paise }, { key: invKey(item.type), creditPaise: sle.value_out_paise }] });
    } else if (disposition === 'use_as_is' || disposition === 'rework') {
      const target = await this.stores.warehouseOfKind(tx, ncr.plant_id, item.type === 'finished' ? 'fg' : 'stores');
      await this.stock.transfer(tx, { companyId: ncr.company_id, docDate, refType: 'ncr', refId: ncr.id, itemId: item.id, warehouseId: rejectedWh.id, toWarehouseId: target.id, lotId: ncr.lot_id, qty, allowBlockedLot: true, idempotencyKey: `ncr:${ncr.id}:${disposition}` });
      if (ncr.lot_id) await tx.lot.update({ where: { id: ncr.lot_id }, data: { qc_status: disposition === 'use_as_is' ? 'deviation' : 'hold' } });
    }
    const r = await tx.ncr.update({ where: { id: ncrId }, data: { status: 'dispositioned', disposition } });
    await this.bus.emit(tx, { type: 'ncr.dispositioned', companyId: ncr.company_id, plantId: ncr.plant_id, entityType: 'ncr', entityId: ncr.id, payload: { ncr_no: ncr.doc_no, disposition, value_paise: ncr.cost_paise.toString() } });
    return r;
  }

  /** A GRN line with open (undispositioned) rejection blocks payment. */
  async hasOpenRejection(tx: Tx, grnLineId: string) {
    const recs = await tx.inspection_record.findMany({ where: { ref_type: 'grn_line', ref_id: grnLineId } });
    if (!recs.length) return false;
    return (await tx.ncr.count({ where: { source_type: 'inspection_record', source_id: { in: recs.map((r) => r.id) }, status: { in: ['open', 'pending_approval'] } } })) > 0;
  }

  /** Test certificate data: readings and heat numbers traced back through lot genealogy. */
  async testCertificate(lotId: string) {
    const lot = await this.prisma.lot.findUniqueOrThrow({ where: { id: lotId } });
    const recs = await this.prisma.inspection_record.findMany({ where: { lot_id: lotId }, include: { readings: true } });
    const heats = new Set<string>();
    const walk = async (id: string, depth = 0) => {
      if (depth > 10) return;
      const l = await this.prisma.lot.findUnique({ where: { id } });
      if (!l) return;
      if (l.heat_no) heats.add(l.heat_no);
      for (const p of l.parent_lot_ids) await walk(p, depth + 1);
    };
    await walk(lotId);
    const item = await this.prisma.item.findUniqueOrThrow({ where: { id: lot.item_id } });
    return { lot_no: lot.lot_no, item: { code: item.code, name: item.name }, heat_numbers: [...heats], inspections: recs };
  }
}
