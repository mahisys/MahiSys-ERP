import { Injectable } from '@nestjs/common';
import { mulQtyRate } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec, num } from '../../common/util';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { SettingsService } from '../platform/settings.service';
import { PostingService } from '../accounts/posting.service';
import { StockService } from './stock.service';
import { addCost } from '../production/cost';

const invKey = (type: string) => (type === 'bought_out' ? 'inventory_bought_out' : type === 'finished' || type === 'semi_finished' ? 'inventory_fg' : 'inventory_raw') as any;

/** Stores and inventory documents (SPEC §8.6): gate entry, GRN, issue, transfer, cycle count. */
@Injectable()
export class StoresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
  ) {}

  async warehouseOfKind(tx: Tx, plantId: string, kind: string, partyId?: string) {
    const w = await tx.warehouse.findFirst({ where: { plant_id: plantId, kind, ...(partyId ? { party_id: partyId } : {}) }, orderBy: { code: 'asc' } });
    if (!w) fail('warehouse_missing', `No ${kind} warehouse configured for this plant${partyId ? ' and party' : ''}`);
    return w!;
  }

  async gateIn(tx: Tx, companyId: string, g: { plant_id: string; doc_date: string; direction: 'in' | 'out'; vehicle_no: string; driver_name?: string; party_type?: string; party_id?: string; against_type?: string; against_id?: string; party_doc_no?: string; weight_kg?: number }) {
    const docNo = await this.series.next(tx, companyId, 'gate_entry', g.plant_id, d(g.doc_date));
    const row = await tx.gate_entry.create({ data: { company_id: companyId, plant_id: g.plant_id, doc_no: docNo, doc_date: d(g.doc_date), direction: g.direction, vehicle_no: g.vehicle_no, driver_name: g.driver_name, party_type: g.party_type, party_id: g.party_id, against_type: g.against_type, against_id: g.against_id, party_doc_no: g.party_doc_no, weight_kg: g.weight_kg ? dec(g.weight_kg) : null, created_by: actorId() } });
    await this.audit.record(tx, 'gate_entry', row.id, 'create', undefined, row);
    await this.bus.emit(tx, { type: g.direction === 'in' ? 'gate_entry.vehicle_arrived' : 'gate_entry.vehicle_left', companyId, plantId: g.plant_id, entityType: 'gate_entry', entityId: row.id, payload: { doc_no: docNo, vehicle_no: g.vehicle_no, party_doc_no: g.party_doc_no } });
    return row;
  }

  /**
   * Save a GRN against PO lines. Excess beyond tolerance is refused; each line gets a lot
   * (heat no. kept), labels are due, and items needing inspection land in the QC-hold
   * warehouse with the lot on hold (SPEC §8.6). Posts GRN accepted: Dr Inventory / Cr GRNI.
   */
  async saveGrn(tx: Tx, companyId: string, g: { plant_id: string; vendor_id: string; doc_date: string; gate_entry_id?: string; vendor_invoice_no?: string; lines: Array<{ po_line_id?: string; item_id: string; received_qty: number; rate_paise?: bigint; heat_no?: string; expiry_date?: string }> }) {
    const docDate = d(g.doc_date);
    const tolerance = (await this.settings.find<number>(companyId, 'stores.grn_excess_tolerance_percent', docDate, tx)) ?? 0;
    const stores = await this.warehouseOfKind(tx, g.plant_id, 'stores');
    const qcHold = await this.warehouseOfKind(tx, g.plant_id, 'qc_hold');
    const docNo = await this.series.next(tx, companyId, 'grn', g.plant_id, docDate);
    const grn = await tx.grn.create({ data: { company_id: companyId, plant_id: g.plant_id, doc_no: docNo, doc_date: docDate, vendor_id: g.vendor_id, warehouse_id: stores.id, gate_entry_id: g.gate_entry_id, vendor_invoice_no: g.vendor_invoice_no, status: 'saved', source_type: g.lines[0]?.po_line_id ? 'purchase_order' : null, created_by: actorId() } });
    let total = 0n;
    const lineEvents: any[] = [];
    for (const [idx, l] of g.lines.entries()) {
      const item = await tx.item.findUniqueOrThrow({ where: { id: l.item_id } });
      let rate = l.rate_paise ?? item.last_purchase_rate_paise;
      let ordered = 0;
      if (l.po_line_id) {
        const pl = await tx.po_line.findUniqueOrThrow({ where: { id: l.po_line_id }, include: { po: true } });
        if (pl.po.vendor_id !== g.vendor_id) fail('po_vendor', 'PO belongs to another vendor');
        if (!['sent', 'acknowledged', 'partially_received', 'approved'].includes(pl.po.status)) fail('po_state', `PO ${pl.po.doc_no} is ${pl.po.status}`);
        ordered = num(pl.qty);
        const openQty = ordered - num(pl.received_qty);
        if (l.received_qty > openQty * (1 + tolerance / 100) + 1e-9) fail('excess_receipt', `Receiving ${l.received_qty} but only ${openQty} open on ${pl.po.doc_no} (tolerance ${tolerance}%)`, `lines.${idx}.received_qty`);
        rate = pl.rate_paise;
        await tx.po_line.update({ where: { id: pl.id }, data: { received_qty: dec(num(pl.received_qty) + l.received_qty) } });
      }
      const hold = item.inspection_required;
      const lot = await tx.lot.create({ data: { company_id: companyId, item_id: item.id, lot_no: `${docNo}-${idx + 1}`, heat_no: l.heat_no, expiry_date: l.expiry_date ? d(l.expiry_date) : null, qc_status: hold ? 'hold' : 'not_required', source_type: 'grn', source_id: grn.id } });
      const value = mulQtyRate(l.received_qty, rate);
      total += value;
      const line = await tx.grn_line.create({ data: { grn_id: grn.id, po_line_id: l.po_line_id, item_id: item.id, ordered_qty: dec(ordered), received_qty: dec(l.received_qty), accepted_qty: dec(hold ? 0 : l.received_qty), uom: item.uom, rate_paise: rate, lot_id: lot.id, heat_no: l.heat_no, qc_status: hold ? 'hold' : 'not_required' } });
      await this.stock.receive(tx, { companyId, docDate, refType: 'grn', refId: grn.id, refLineId: line.id, itemId: item.id, warehouseId: hold ? qcHold.id : stores.id, lotId: lot.id, heatNo: l.heat_no, qty: l.received_qty, valuePaise: value, idempotencyKey: `grn:${line.id}` });
      await tx.item.update({ where: { id: item.id }, data: { last_purchase_rate_paise: rate } });
      await this.posting.post(tx, { companyId, plantId: g.plant_id, docDate, narration: `GRN ${docNo} ${item.code}`, idempotencySuffix: line.id, event: { type: 'grn_accepted', sourceType: 'grn', sourceId: grn.id, valuePaise: value, inventoryKey: invKey(item.type) } });
      lineEvents.push({ grn_line_id: line.id, lot_id: lot.id, item_id: item.id, item_code: item.code, qty: l.received_qty, inspection_required: hold });
      if (hold) {
        await this.bus.emit(tx, { type: 'grn_line.inspection_pending', companyId, plantId: g.plant_id, entityType: 'grn_line', entityId: line.id, payload: { doc_no: docNo, item_code: item.code, lot_no: lot.lot_no, qty: l.received_qty, lot_id: lot.id } });
      }
    }
    // PO status follows receipts
    const poIds = [...new Set((await tx.po_line.findMany({ where: { id: { in: g.lines.map((l) => l.po_line_id!).filter(Boolean) } } })).map((p) => p.po_id))];
    for (const poId of poIds) {
      const ls = await tx.po_line.findMany({ where: { po_id: poId } });
      const full = ls.every((x) => num(x.received_qty) >= num(x.qty) - 1e-9);
      const po = await tx.purchase_order.update({ where: { id: poId }, data: { status: full ? 'received' : 'partially_received' } });
      await this.bus.emit(tx, { type: full ? 'purchase_order.received' : 'purchase_order.partially_received', companyId, plantId: g.plant_id, entityType: 'purchase_order', entityId: poId, payload: { doc_no: po.doc_no } });
    }
    if (g.gate_entry_id) await tx.gate_entry.update({ where: { id: g.gate_entry_id }, data: { status: 'unloaded' } });
    await this.audit.record(tx, 'grn', grn.id, 'create', undefined, { ...grn, lines: lineEvents });
    await this.bus.emit(tx, {
      type: 'grn.saved', companyId, plantId: g.plant_id, entityType: 'grn', entityId: grn.id,
      payload: { doc_no: docNo, vendor_id: g.vendor_id, value_paise: total.toString(), lines: lineEvents, related: g.gate_entry_id ? [{ type: 'gate_entry', id: g.gate_entry_id }] : [] },
    });
    return tx.grn.findUniqueOrThrow({ where: { id: grn.id }, include: { lines: true } });
  }

  /**
   * Issue material against a work order, lot by lot (FIFO/FEFO suggestion when no lot given).
   * Held or rejected lots cannot be issued. Posts material_issued: Dr WIP / Cr Inventory.
   */
  /**
   * Issue material to a work order (cost goes to its WIP) or, with `department`, to a department
   * for consumables and spares (cost goes straight to expense through the stock-adjustment account).
   */
  async issueToWorkOrder(tx: Tx, companyId: string, p: { work_order_id?: string; department?: string; plant_id?: string; warehouse_id?: string; doc_date: string; lines: Array<{ item_id: string; qty: number; lot_id?: string }> }) {
    const wo = p.work_order_id ? await tx.work_order.findUniqueOrThrow({ where: { id: p.work_order_id }, include: { materials: true } }) : null;
    if (wo && !['released', 'in_progress'].includes(wo.status)) fail('wo_state', `Work order ${wo.doc_no} is ${wo.status}; release it first`);
    if (!wo && !(p.department?.trim() && p.plant_id)) fail('issue_target', 'Choose a work order, or a department and plant');
    const plantId = wo ? wo.plant_id : p.plant_id!;
    const target = wo ? wo.doc_no : p.department!.trim();
    const docDate = d(p.doc_date);
    const wh = p.warehouse_id ? await tx.warehouse.findUniqueOrThrow({ where: { id: p.warehouse_id } }) : await this.warehouseOfKind(tx, plantId, 'stores');
    const docNo = await this.series.next(tx, companyId, 'material_issue', plantId, docDate);
    const issue = await tx.material_issue.create({ data: { company_id: companyId, plant_id: plantId, doc_no: docNo, doc_date: docDate, work_order_id: wo?.id ?? null, department: wo ? null : target, warehouse_id: wh.id, created_by: actorId() } });
    let total = 0n;
    for (const l of p.lines) {
      const item = await tx.item.findUniqueOrThrow({ where: { id: l.item_id } });
      const plan: Array<{ lotId: string | null; qty: number }> = [];
      if (l.lot_id || item.tracking === 'none') plan.push({ lotId: l.lot_id ?? null, qty: l.qty });
      else {
        let need = l.qty;
        for (const lot of await this.stock.availableLots(tx, item.id, wh.id, !!item.shelf_life_days)) {
          if (need <= 1e-9) break;
          const take = Math.min(need, lot.qty);
          plan.push({ lotId: lot.id, qty: take });
          need = Math.round((need - take) * 10000) / 10000;
        }
        if (need > 1e-9) fail('insufficient_stock', `Short by ${need} ${item.uom} of ${item.code} (held or rejected lots cannot be issued)`);
      }
      for (const pl of plan) {
        const sle = await this.stock.issue(tx, { companyId, docDate, refType: 'material_issue', refId: issue.id, itemId: item.id, warehouseId: wh.id, lotId: pl.lotId, qty: pl.qty });
        await tx.material_issue_line.create({ data: { issue_id: issue.id, item_id: item.id, lot_id: pl.lotId, qty: dec(pl.qty), value_paise: sle.value_out_paise } });
        total += sle.value_out_paise;
        const narration = `Issue ${docNo} to ${target}`;
        if (wo) await this.posting.post(tx, { companyId, plantId, docDate, idempotencySuffix: String(sle.id), narration, event: { type: 'material_issued', sourceType: 'material_issue', sourceId: issue.id, valuePaise: sle.value_out_paise, inventoryKey: invKey(item.type) } });
        else await this.posting.post(tx, { companyId, plantId, docDate, idempotencySuffix: String(sle.id), narration, event: { type: 'stock_adjustment', sourceType: 'material_issue', sourceId: issue.id, valuePaise: -sle.value_out_paise, inventoryKey: invKey(item.type) } });
      }
      const m = wo?.materials.find((x) => x.item_id === item.id);
      if (m) await tx.work_order_material.update({ where: { id: m.id }, data: { issued_qty: dec(num(m.issued_qty) + l.qty) } });
    }
    if (wo) {
      const freshWo = await tx.work_order.findUniqueOrThrow({ where: { id: wo.id } });
      await tx.work_order.update({ where: { id: wo.id }, data: { actual_cost: addCost(freshWo.actual_cost, 'material', total) } });
      const updated = await tx.work_order_material.findMany({ where: { work_order_id: wo.id } });
      const complete = updated.every((m) => num(m.issued_qty) >= num(m.required_qty) - 1e-9);
      await this.bus.emit(tx, { type: complete ? 'work_order.material_issued' : 'work_order.material_partially_issued', companyId, plantId, entityType: 'work_order', entityId: wo.id, payload: { doc_no: wo.doc_no, issue_no: docNo, value_paise: total.toString() } });
    }
    return tx.material_issue.findUniqueOrThrow({ where: { id: issue.id }, include: { lines: true } });
  }

  async transfer(tx: Tx, companyId: string, p: { from_warehouse_id: string; to_warehouse_id: string; item_id: string; lot_id?: string; qty: number; doc_date: string }) {
    const from = await tx.warehouse.findUniqueOrThrow({ where: { id: p.from_warehouse_id } });
    const to = await tx.warehouse.findUniqueOrThrow({ where: { id: p.to_warehouse_id } });
    if (from.kind === 'qc_hold' || to.kind === 'qc_hold') fail('qc_transfer', 'Stock moves in and out of QC hold only through inspection');
    const item = await tx.item.findUniqueOrThrow({ where: { id: p.item_id } });
    const docNo = await this.series.next(tx, companyId, 'stock_transfer', from.plant_id, d(p.doc_date));
    const t = await tx.stock_transfer.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(p.doc_date), from_warehouse_id: from.id, to_warehouse_id: to.id, item_id: p.item_id, lot_id: p.lot_id, qty: dec(p.qty), created_by: actorId() } });
    // A lot-tracked item moves lot by lot (oldest first), so each lot keeps its own balance.
    const plan: Array<{ lotId: string | null; qty: number }> = [];
    if (p.lot_id || item.tracking === 'none') plan.push({ lotId: p.lot_id ?? null, qty: p.qty });
    else {
      let need = p.qty;
      for (const lot of await this.stock.availableLots(tx, item.id, from.id, !!item.shelf_life_days)) {
        if (need <= 1e-9) break;
        const take = Math.min(need, lot.qty);
        plan.push({ lotId: lot.id, qty: take });
        need = Math.round((need - take) * 10000) / 10000;
      }
      if (need > 1e-9) fail('insufficient_stock', `Short by ${need} ${item.uom} of ${item.code} in ${from.code} (held or rejected lots cannot be moved)`);
    }
    for (const pl of plan) {
      await this.stock.transfer(tx, { companyId, docDate: d(p.doc_date), refType: 'stock_transfer', refId: t.id, itemId: p.item_id, warehouseId: from.id, toWarehouseId: to.id, lotId: pl.lotId, qty: pl.qty, idempotencyKey: plan.length > 1 ? `tr:${t.id}:${pl.lotId}` : undefined });
    }
    // ASSUMPTION: transfers inside one GSTIN do not post (same inventory account); inter-GSTIN transfers use interstate_stock_transfer (not wired in v1 UI).
    await this.bus.emit(tx, { type: 'stock_transfer.done', companyId, plantId: from.plant_id, entityType: 'stock_transfer', entityId: t.id, payload: { doc_no: docNo } });
    return t;
  }

  async scheduleCount(tx: Tx, companyId: string, p: { warehouse_id: string; doc_date: string; item_ids: string[] }) {
    const wh = await tx.warehouse.findUniqueOrThrow({ where: { id: p.warehouse_id } });
    const docNo = await this.series.next(tx, companyId, 'cycle_count', wh.plant_id, d(p.doc_date));
    // One line per lot that holds stock (counts and adjustments are per lot), plus one for stock held without a lot.
    const lines: Array<{ item_id: string; lot_id: string | null; book_qty: ReturnType<typeof dec> }> = [];
    for (const id of p.item_ids) {
      const perLot: Array<{ lot_id: string | null; qty: string | number | null }> = await tx.$queryRaw`
        SELECT lot_id, SUM(qty_in) - SUM(qty_out) AS qty FROM stock_ledger_entry
         WHERE item_id = ${id}::uuid AND warehouse_id = ${wh.id}::uuid GROUP BY lot_id`;
      const held = perLot.filter((r) => r.lot_id && Math.abs(num(r.qty)) > 1e-9);
      for (const r of held) lines.push({ item_id: id, lot_id: r.lot_id, book_qty: dec(num(r.qty)) });
      const unlotted = num(perLot.find((r) => !r.lot_id)?.qty ?? 0);
      if (!held.length || Math.abs(unlotted) > 1e-9) lines.push({ item_id: id, lot_id: null, book_qty: dec(unlotted) });
    }
    const cc = await tx.cycle_count.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(p.doc_date), warehouse_id: wh.id, lines: { create: lines } }, include: { lines: true } });
    await this.bus.emit(tx, { type: 'cycle_count.scheduled', companyId, plantId: wh.plant_id, entityType: 'cycle_count', entityId: cc.id, payload: { doc_no: docNo, items: lines.length } });
    return cc;
  }

  async recordCount(tx: Tx, countId: string, counts: Array<{ line_id: string; counted_qty: number }>) {
    for (const c of counts) await tx.cycle_count_line.update({ where: { id: c.line_id }, data: { counted_qty: dec(c.counted_qty) } });
    const cc = await tx.cycle_count.update({ where: { id: countId }, data: { status: 'counted' } });
    await this.bus.emit(tx, { type: 'cycle_count.counted', companyId: cc.company_id, entityType: 'cycle_count', entityId: cc.id, payload: { doc_no: cc.doc_no } });
    return cc;
  }

  /** Variance approval posts stock adjustment (gain or loss) through the posting service. */
  async approveCount(tx: Tx, countId: string) {
    const cc = await tx.cycle_count.findUniqueOrThrow({ where: { id: countId }, include: { lines: true } });
    if (cc.status !== 'counted') fail('count_state', 'Record the count first');
    for (const l of cc.lines) {
      const diff = Math.round((num(l.counted_qty) - num(l.book_qty)) * 10000) / 10000;
      if (diff === 0) continue;
      const item = await tx.item.findUniqueOrThrow({ where: { id: l.item_id } });
      let value: bigint;
      if (diff > 0) {
        const lastRate = item.last_purchase_rate_paise || item.standard_cost_paise;
        value = mulQtyRate(diff, lastRate);
        await this.stock.receive(tx, { companyId: cc.company_id, docDate: cc.doc_date, refType: 'cycle_count', refId: cc.id, refLineId: l.id, itemId: l.item_id, warehouseId: cc.warehouse_id, lotId: l.lot_id, qty: diff, valuePaise: value, idempotencyKey: `cc:${l.id}` });
      } else {
        const sle = await this.stock.issue(tx, { companyId: cc.company_id, docDate: cc.doc_date, refType: 'cycle_count', refId: cc.id, refLineId: l.id, itemId: l.item_id, warehouseId: cc.warehouse_id, lotId: l.lot_id, qty: -diff, idempotencyKey: `cc:${l.id}`, allowBlockedLot: true });
        value = -sle.value_out_paise;
      }
      await this.posting.post(tx, { companyId: cc.company_id, docDate: cc.doc_date, idempotencySuffix: l.id, event: { type: 'stock_adjustment', sourceType: 'cycle_count', sourceId: cc.id, valuePaise: value, inventoryKey: invKey(item.type) } });
    }
    const r = await tx.cycle_count.update({ where: { id: countId }, data: { status: 'approved' } });
    await this.bus.emit(tx, { type: 'cycle_count.approved', companyId: cc.company_id, entityType: 'cycle_count', entityId: cc.id, payload: { doc_no: cc.doc_no } });
    return r;
  }

  /** Items at or below reorder level → reorder indents (SPEC §8.6 automations). */
  async belowReorder(companyId: string) {
    const items = await this.prisma.item.findMany({ where: { company_id: companyId, active: true, reorder_level: { gt: 0 } } });
    const out = [];
    for (const it of items) {
      const qty = await this.stock.onHand(this.prisma, it.id);
      if (qty <= num(it.reorder_level)) out.push({ item_id: it.id, code: it.code, on_hand: qty, reorder_level: num(it.reorder_level), suggested_qty: Math.max(num(it.max_qty) - qty, num(it.reorder_level)) });
    }
    return out;
  }
}
