import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { dec, num } from '../../common/util';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { ApprovalService } from '../platform/approval.service';

export interface BomLineInput { child_item_id: string; qty: number; uom: string; scrap_percent?: number; line_kind?: string; operation_seq?: number; alternates?: string[] }

/** Engineering and master data (SPEC §8.3): BOM, routing, drawings with revision control, ECN. */
@Injectable()
export class EngineeringService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly approvals: ApprovalService,
  ) {}

  onModuleInit() {
    this.bus.subscribe('engineering.ecn_approved', 'approval.decided', async (e, tx) => {
      const p = e.payload as any;
      if (e.entity_type !== 'ecn' || p.final === 'pending') return;
      if (p.final === 'approved') await this.implementEcn(tx, e.entity_id);
      else await tx.ecn.update({ where: { id: e.entity_id }, data: { status: 'rejected' } });
    });
  }

  async createBom(tx: Tx, companyId: string, itemId: string, lines: BomLineInput[], kind = 'bom', yieldPercent = 100) {
    if (lines.some((l) => l.child_item_id === itemId)) fail('bom_cycle', 'An item cannot contain itself');
    const last = await tx.bom.findFirst({ where: { item_id: itemId }, orderBy: { revision: 'desc' } });
    const bom = await tx.bom.create({
      data: {
        company_id: companyId, item_id: itemId, revision: (last?.revision ?? 0) + 1, kind, yield_percent: dec(yieldPercent),
        lines: { create: lines.map((l) => ({ child_item_id: l.child_item_id, qty: dec(l.qty), uom: l.uom, scrap_percent: dec(l.scrap_percent ?? 0), line_kind: l.line_kind ?? 'made', operation_seq: l.operation_seq, alternates: l.alternates ?? [] })) },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, 'bom', bom.id, 'create', undefined, bom);
    return bom;
  }

  /** Only one released BOM per item (DB partial unique index backs this up). */
  async releaseBom(tx: Tx, bomId: string) {
    const bom = await tx.bom.findUniqueOrThrow({ where: { id: bomId }, include: { lines: true } });
    await this.assertNoCycle(tx, bom.item_id, bom.lines.map((l) => l.child_item_id));
    await tx.bom.updateMany({ where: { item_id: bom.item_id, status: 'released' }, data: { status: 'obsolete' } });
    const r = await tx.bom.update({ where: { id: bomId }, data: { status: 'released' } });
    await this.bus.emit(tx, { type: 'bom.released', companyId: bom.company_id, entityType: 'bom', entityId: bom.id, payload: { item_id: bom.item_id, revision: bom.revision } });
    return r;
  }

  private async assertNoCycle(tx: Tx, root: string, children: string[], seen = new Set<string>()) {
    for (const c of children) {
      if (c === root) fail('bom_cycle', 'This BOM would contain its own parent');
      if (seen.has(c)) continue;
      seen.add(c);
      const b = await tx.bom.findFirst({ where: { item_id: c, status: 'released' }, include: { lines: true } });
      if (b) await this.assertNoCycle(tx, root, b.lines.map((l) => l.child_item_id), seen);
    }
  }

  /** Multi-level explosion of the released BOM (phantoms flattened into their parent). */
  async explode(itemId: string, qty = 1, depth = 0): Promise<any[]> {
    if (depth > 20) fail('bom_depth', 'BOM is deeper than 20 levels');
    const bom = await this.prisma.bom.findFirst({ where: { item_id: itemId, status: 'released' }, include: { lines: true } });
    if (!bom) return [];
    const out: any[] = [];
    for (const l of bom.lines) {
      const child = await this.prisma.item.findUniqueOrThrow({ where: { id: l.child_item_id } });
      const need = (qty * num(l.qty) * (1 + num(l.scrap_percent) / 100)) / num(bom.base_qty);
      const children = await this.explode(l.child_item_id, need, depth + 1);
      if (l.line_kind === 'phantom') out.push(...children.map((c) => ({ ...c, level: depth + 1 })));
      else out.push({ level: depth + 1, item_id: child.id, code: child.code, name: child.name, uom: l.uom, qty: Math.round(need * 10000) / 10000, line_kind: l.line_kind, scrap_percent: num(l.scrap_percent), children });
    }
    return out;
  }

  async whereUsed(itemId: string) {
    const lines = await this.prisma.bom_line.findMany({ where: { child_item_id: itemId, bom: { status: 'released' } }, include: { bom: true } });
    const parents = await this.prisma.item.findMany({ where: { id: { in: lines.map((l) => l.bom.item_id) } } });
    return lines.map((l) => ({ parent: parents.find((p) => p.id === l.bom.item_id), qty: num(l.qty), bom_revision: l.bom.revision }));
  }

  async createRouting(tx: Tx, companyId: string, itemId: string, ops: Array<{ seq: number; name: string; work_centre_id: string; setup_minutes?: number; cycle_minutes?: number; is_outside?: boolean; jobwork_vendor_id?: string; jobwork_rate_paise?: bigint; is_inspection_point?: boolean }>) {
    const last = await tx.routing.findFirst({ where: { item_id: itemId }, orderBy: { revision: 'desc' } });
    await tx.routing.updateMany({ where: { item_id: itemId, status: 'released' }, data: { status: 'obsolete' } });
    return tx.routing.create({
      data: {
        company_id: companyId, item_id: itemId, revision: (last?.revision ?? 0) + 1,
        operations: { create: ops.map((o) => ({ seq: o.seq, name: o.name, work_centre_id: o.work_centre_id, setup_minutes: dec(o.setup_minutes ?? 0), cycle_minutes: dec(o.cycle_minutes ?? 0), is_outside: o.is_outside ?? false, jobwork_vendor_id: o.jobwork_vendor_id, jobwork_rate_paise: o.jobwork_rate_paise ?? 0n, is_inspection_point: o.is_inspection_point ?? false })) },
      },
      include: { operations: true },
    });
  }

  async releasedDrawing(tx: Tx | PrismaService, itemId: string) {
    return tx.drawing_revision.findFirst({ where: { status: 'released', drawing: { item_id: itemId } }, include: { drawing: true } });
  }

  /**
   * Release a drawing revision: supersede the old one (blocked on the shop floor),
   * move open job cards to the new revision and flag open work orders (SPEC §8.3).
   */
  async releaseDrawingRevision(tx: Tx, revisionId: string, ecnId?: string) {
    const rev = await tx.drawing_revision.findUniqueOrThrow({ where: { id: revisionId }, include: { drawing: true } });
    await tx.drawing_revision.updateMany({ where: { drawing_id: rev.drawing_id, status: 'released' }, data: { status: 'superseded' } });
    const r = await tx.drawing_revision.update({ where: { id: revisionId }, data: { status: 'released', released_at: new Date(), ecn_id: ecnId } });
    const openWos = await tx.work_order.findMany({ where: { item_id: rev.drawing.item_id, status: { in: ['draft', 'released', 'in_progress'] } } });
    await tx.job_card.updateMany({ where: { work_order_id: { in: openWos.map((w) => w.id) }, status: { not: 'completed' } }, data: { drawing_revision_id: revisionId } });
    await this.bus.emit(tx, {
      type: 'drawing.revision_released', companyId: rev.drawing.company_id, entityType: 'drawing_revision', entityId: revisionId,
      payload: { item_id: rev.drawing.item_id, drawing_no: rev.drawing.number, revision: rev.revision, affected_work_orders: openWos.map((w) => w.doc_no) },
    });
    return r;
  }

  /** ECN impact list: open orders, WIP, stock, open POs (SPEC §8.3). */
  async ecnImpact(tx: Tx, itemId: string) {
    const [sos, wos, stock, pos] = await Promise.all([
      tx.sales_order_line.findMany({ where: { item_id: itemId, sales_order: { status: { in: ['accepted', 'in_production', 'credit_hold', 'margin_hold'] } } }, include: { sales_order: { select: { doc_no: true } } } }),
      tx.work_order.findMany({ where: { item_id: itemId, status: { in: ['draft', 'released', 'in_progress'] } }, select: { doc_no: true, qty: true, status: true } }),
      tx.stock_ledger_entry.aggregate({ where: { item_id: itemId }, _sum: { qty_in: true, qty_out: true } }),
      tx.po_line.findMany({ where: { item_id: itemId, po: { status: { in: ['approved', 'sent', 'acknowledged', 'partially_received'] } } }, include: { po: { select: { doc_no: true } } } }),
    ]);
    return {
      open_orders: sos.map((s) => ({ so: s.sales_order.doc_no, qty: num(s.qty) })),
      wip: wos.map((w) => ({ wo: w.doc_no, qty: num(w.qty), status: w.status })),
      stock_qty: num(stock._sum.qty_in) - num(stock._sum.qty_out),
      open_pos: pos.map((p) => ({ po: p.po.doc_no, qty: num(p.qty) - num(p.received_qty) })),
    };
  }

  async createEcn(tx: Tx, companyId: string, p: { item_id: string; description: string; to_revision: string; wip_decision: string; doc_date: Date }) {
    const docNo = await this.series.next(tx, companyId, 'ecn', null, p.doc_date);
    const current = await this.releasedDrawing(tx, p.item_id);
    const impact = await this.ecnImpact(tx, p.item_id);
    const ecn = await tx.ecn.create({ data: { company_id: companyId, doc_no: docNo, doc_date: p.doc_date, item_id: p.item_id, description: p.description, from_revision: current?.revision ?? null, to_revision: p.to_revision, wip_decision: p.wip_decision, impact: impact as any, status: 'pending_approval' } });
    await this.approvals.request(tx, { companyId, plantId: null, entityType: 'ecn', entityId: ecn.id, docNo, valuePaise: 0n, roles: ['design_engineering', 'plant_head'] });
    await this.bus.emit(tx, { type: 'ecn.raised', companyId, entityType: 'ecn', entityId: ecn.id, payload: { doc_no: docNo, impact } });
    return ecn;
  }

  /** Called when the ECN approval completes: release the new drawing revision. */
  async implementEcn(tx: Tx, ecnId: string) {
    const ecn = await tx.ecn.findUniqueOrThrow({ where: { id: ecnId } });
    const drawing = await tx.drawing.findFirst({ where: { item_id: ecn.item_id } });
    if (!drawing) fail('no_drawing', 'Item has no drawing');
    const rev = await tx.drawing_revision.findFirst({ where: { drawing_id: drawing!.id, revision: ecn.to_revision } });
    if (!rev) fail('no_revision', `Upload drawing revision ${ecn.to_revision} first`);
    await this.releaseDrawingRevision(tx, rev!.id, ecn.id);
    return tx.ecn.update({ where: { id: ecnId }, data: { status: 'implemented' } });
  }
}
