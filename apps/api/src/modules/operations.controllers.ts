/**
 * HTTP controllers for the business modules. Each endpoint declares its permission
 * (enforced server-side by PermissionGuard) and delegates to the module service.
 */
import { Body, Controller, ForbiddenException, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { MetaWhatsAppAdapter, StorageAdapter } from '@mahisys/integrations';
import { buildGstr1Json } from '@mahisys/domain';
import { STORAGE } from './files/files.controller';
import { PrismaService } from '../common/prisma.service';
import { actor, assertPlantScope, can } from '../common/context';
import { z, parse, uuid, dateStr, paise, listQuery } from '../common/zod';
import { d, istDate } from '../common/util';
import { Clock } from '../common/clock';
import { Permission, Public, Realm } from './platform/guards';
import { listArgs, paged, withNames } from './platform/list';
import { StoresService } from './stores/stores.service';
import { StockService } from './stores/stock.service';
import { PurchaseService } from './purchase/purchase.service';
import { QualityService } from './quality/quality.service';
import { SalesService } from './sales/sales.service';
import { PlanningService } from './planning/planning.service';
import { ProductionService } from './production/production.service';
import { JobworkService } from './jobwork/jobwork.service';
import { MaintenanceService } from './maintenance/maintenance.service';
import { DispatchService } from './dispatch/dispatch.service';
import { EinvoiceService } from './dispatch/einvoice.service';
import { FinanceService } from './finance/finance.service';
import { DashboardService } from './dashboard/dashboard.service';
import { TaskEngine } from './platform/task-engine.service';
import { EventBus } from './platform/events.service';
import { ApprovalService } from './platform/approval.service';
import { AuthService } from './platform/auth.service';
import { fail } from '../common/errors';
import { ImportKind, ImportService, TEMPLATES } from './imports/import.service';
import { NotesService } from './finance/notes.service';
import { InvoicePrintService } from './print/invoice-print.service';
import { AuditService } from './platform/audit.service';
import { CapaService } from './quality/capa.service';
import { RfqService } from './purchase/rfq.service';
import { DATASETS, ReportService } from './reports/report.service';
import { toCsv } from './platform/list';

const docList = (model: string, sortable: string[], search: string[], extra?: (a: any) => any) =>
  async function (this: { prisma: PrismaService }, q: unknown, res: any) {
    const a = actor();
    const lq = parse(listQuery, q);
    const args = listArgs(lq, sortable, search);
    const where: any = { ...args.where, company_id: a.companyId, ...(extra ? extra(a) : {}) };
    // Plant scope on lists: users without an all-plants grant see only their plants' documents.
    if (sortable.includes('plant_id') && !a.roles.some((r: any) => r.plantId === null)) {
      where.plant_id = { in: [...new Set(a.roles.map((r: any) => r.plantId))] };
    }
    const m = (this.prisma as any)[model];
    return paged(lq, () => m.count({ where }), async () => withNames(this.prisma, await m.findMany({ ...args, where })), res);
  };

const DOC_SORT = ['doc_no', 'doc_date', 'status', 'created_at', 'plant_id'];

// ───────────── Stores ─────────────
@Controller('stores')
export class StoresController {
  constructor(readonly prisma: PrismaService, private readonly stores: StoresService, private readonly stock: StockService) {}

  @Post('gate-entries') @Permission('gate_entry', 'create')
  gate(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, doc_date: dateStr, direction: z.enum(['in', 'out']), vehicle_no: z.string().min(4), driver_name: z.string().optional(), party_type: z.string().optional(), party_id: uuid.optional(), against_type: z.string().optional(), against_id: uuid.optional(), party_doc_no: z.string().optional(), weight_kg: z.coerce.number().optional() }), body);
    assertPlantScope(actor(), b.plant_id);
    return this.prisma.tx((tx) => this.stores.gateIn(tx, actor().companyId, b));
  }

  @Get('gate-entries') @Permission('gate_entry', 'view')
  gates(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('gate_entry', [...DOC_SORT, 'vehicle_no'], ['doc_no', 'vehicle_no']).call(this, q, res);
  }

  @Post('grns') @Permission('grn', 'create')
  grn(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, vendor_id: uuid, doc_date: dateStr, gate_entry_id: uuid.optional(), vendor_invoice_no: z.string().optional(), lines: z.array(z.object({ po_line_id: uuid.optional(), item_id: uuid, received_qty: z.coerce.number().positive(), rate_paise: paise.optional(), heat_no: z.string().optional(), expiry_date: dateStr.optional() })).min(1) }), body);
    assertPlantScope(actor(), b.plant_id);
    return this.prisma.tx((tx) => this.stores.saveGrn(tx, actor().companyId, b));
  }

  @Get('grns') @Permission('grn', 'view')
  grns(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('grn', [...DOC_SORT, 'vendor_id'], ['doc_no', 'vendor_invoice_no']).call(this, q, res);
  }

  @Get('grns/:id') @Permission('grn', 'view')
  async grnGet(@Param('id') id: string) {
    const g = await this.prisma.grn.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    // GRN detail screen: names and the POs the lines were received against.
    const poLines = await this.prisma.po_line.findMany({ where: { id: { in: g.lines.map((l) => l.po_line_id!).filter(Boolean) } }, include: { po: { select: { id: true, doc_no: true } } } });
    const [named] = await withNames(this.prisma, [g]);
    const lines = (await withNames(this.prisma, g.lines)).map((l: any) => ({ ...l, po_id: poLines.find((p) => p.id === l.po_line_id)?.po.id ?? null, po_no: poLines.find((p) => p.id === l.po_line_id)?.po.doc_no ?? null }));
    return { ...named, lines };
  }

  @Post('issues') @Permission('material_issue', 'create')
  issue(@Body() body: unknown) {
    const b = parse(z.object({ work_order_id: uuid.optional(), department: z.string().max(80).optional(), plant_id: uuid.optional(), warehouse_id: uuid.optional(), doc_date: dateStr, lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), lot_id: uuid.optional() })).min(1) }), body);
    return this.prisma.tx((tx) => this.stores.issueToWorkOrder(tx, actor().companyId, b));
  }

  @Post('transfers') @Permission('stock_transfer', 'create')
  transfer(@Body() body: unknown) {
    const b = parse(z.object({ from_warehouse_id: uuid, to_warehouse_id: uuid, item_id: uuid, lot_id: uuid.optional(), qty: z.coerce.number().positive(), doc_date: dateStr }), body);
    return this.prisma.tx((tx) => this.stores.transfer(tx, actor().companyId, b));
  }

  @Post('cycle-counts') @Permission('cycle_count', 'create')
  count(@Body() body: unknown) {
    const b = parse(z.object({ warehouse_id: uuid, doc_date: dateStr, item_ids: z.array(uuid).min(1) }), body);
    return this.prisma.tx((tx) => this.stores.scheduleCount(tx, actor().companyId, b));
  }

  @Post('cycle-counts/:id/count') @Permission('cycle_count', 'edit')
  record(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ counts: z.array(z.object({ line_id: uuid, counted_qty: z.coerce.number().min(0) })) }), body);
    return this.prisma.tx((tx) => this.stores.recordCount(tx, id, b.counts));
  }

  @Post('cycle-counts/:id/approve') @Permission('cycle_count', 'approve')
  approveCount(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.stores.approveCount(tx, id));
  }

  @Get('cycle-counts') @Permission('cycle_count', 'view')
  counts(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('cycle_count', ['doc_no', 'doc_date', 'status', 'created_at', 'warehouse_id'], ['doc_no']).call(this, q, res);
  }

  @Get('cycle-counts/:id') @Permission('cycle_count', 'view')
  async countGet(@Param('id') id: string) {
    const cc = await this.prisma.cycle_count.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const lots = await this.prisma.lot.findMany({ where: { id: { in: cc.lines.map((l) => l.lot_id).filter(Boolean) as string[] } } });
    return { ...cc, lines: (await withNames(this.prisma, cc.lines)).map((l: any) => ({ ...l, lot_no: lots.find((x) => x.id === l.lot_id)?.lot_no ?? null, heat_no: lots.find((x) => x.id === l.lot_id)?.heat_no ?? null })) };
  }

  @Get('issues') @Permission('material_issue', 'view')
  async issues(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    const r: any = await docList('material_issue', [...DOC_SORT, 'work_order_id'], ['doc_no']).call(this, q, res);
    if (!r) return r;
    const wos = await this.prisma.work_order.findMany({ where: { id: { in: r.data.map((x: any) => x.work_order_id).filter(Boolean) } }, select: { id: true, doc_no: true } });
    return { ...r, data: r.data.map((x: any) => ({ ...x, work_order_no: wos.find((w) => w.id === x.work_order_id)?.doc_no ?? null })) };
  }

  @Get('transfers') @Permission('stock_transfer', 'view')
  transfers(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('stock_transfer', ['doc_no', 'doc_date', 'status', 'created_at', 'item_id'], ['doc_no']).call(this, q, res);
  }

  @Get('stock') @Permission('stock', 'view')
  statement(@Query('as_of') asOf?: string) {
    return this.stock.statement(actor().companyId, asOf ? d(asOf) : undefined);
  }

  /** Stock by lot with heat number, QC status and age in days (paginated). */
  @Get('stock/lots') @Permission('stock', 'view')
  async stockByLot(@Query('page') page = '1', @Query('pageSize') pageSize = '50', @Query('q') q?: string) {
    const a = actor();
    const size = Math.min(Number(pageSize) || 50, 500);
    const off = (Math.max(1, Number(page) || 1) - 1) * size;
    const like = q ? `%${q}%` : null;
    const rows: any[] = await this.prisma.$queryRaw`
      SELECT i.code AS item_code, i.name AS item_name, i.uom, w.code AS warehouse_code, w.kind AS warehouse_kind, l.id AS lot_id, l.lot_no, l.heat_no, l.qc_status,
             (CURRENT_DATE - MIN(s.doc_date)) AS age_days, SUM(s.qty_in) - SUM(s.qty_out) AS qty, SUM(s.value_in_paise) - SUM(s.value_out_paise) AS value_paise
        FROM stock_ledger_entry s JOIN item i ON i.id = s.item_id JOIN warehouse w ON w.id = s.warehouse_id LEFT JOIN lot l ON l.id = s.lot_id
       WHERE s.company_id = ${a.companyId}::uuid AND (${like}::text IS NULL OR i.code ILIKE ${like} OR l.lot_no ILIKE ${like} OR l.heat_no ILIKE ${like})
       GROUP BY i.code, i.name, i.uom, w.code, w.kind, l.id, l.lot_no, l.heat_no, l.qc_status
      HAVING SUM(s.qty_in) - SUM(s.qty_out) <> 0
       ORDER BY i.code, l.lot_no LIMIT ${size} OFFSET ${off}`;
    const cnt: any[] = await this.prisma.$queryRaw`
      SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM stock_ledger_entry s JOIN item i ON i.id = s.item_id LEFT JOIN lot l ON l.id = s.lot_id
       WHERE s.company_id = ${a.companyId}::uuid AND (${like}::text IS NULL OR i.code ILIKE ${like} OR l.lot_no ILIKE ${like} OR l.heat_no ILIKE ${like})
       GROUP BY s.item_id, s.warehouse_id, l.id HAVING SUM(s.qty_in) - SUM(s.qty_out) <> 0) x`;
    return { data: rows.map((r) => ({ ...r, qty: Number(r.qty), age_days: Number(r.age_days), value_paise: BigInt(r.value_paise) })), total: cnt[0]?.n ?? 0, page: Number(page) || 1, pageSize: size };
  }

  @Get('stock/:itemId/lots') @Permission('stock', 'view')
  lots(@Param('itemId') itemId: string, @Query('warehouse_id') wh: string) {
    return this.stock.availableLots(this.prisma, itemId, wh);
  }

  @Get('ledger/:itemId') @Permission('stock', 'view')
  ledger(@Param('itemId') itemId: string) {
    return this.prisma.stock_ledger_entry.findMany({ where: { item_id: itemId, company_id: actor().companyId }, orderBy: { id: 'asc' }, take: 1000 });
  }

  @Get('reorder') @Permission('stock', 'view')
  reorder() {
    return this.stores.belowReorder(actor().companyId);
  }

  /** Traceability (SPEC §7): heat number forward to finished lots and customers. */
  @Get('trace/heat/:heat') @Permission('stock', 'view')
  async traceHeat(@Param('heat') heat: string) {
    const a = actor();
    const start = await this.prisma.lot.findMany({ where: { company_id: a.companyId, heat_no: heat } });
    const seen = new Map<string, any>();
    let frontier = start.map((l) => l.id);
    for (let i = 0; i < 10 && frontier.length; i++) {
      const next = await this.prisma.lot.findMany({ where: { parent_lot_ids: { hasSome: frontier } } });
      next.forEach((l) => seen.set(l.id, l));
      frontier = next.map((l) => l.id);
    }
    const lots = [...seen.values()];
    const invLines = await this.prisma.invoice_line.findMany({ where: { lot_id: { in: lots.map((l) => l.id) } }, include: { invoice: true } });
    const custs = await this.prisma.customer.findMany({ where: { id: { in: invLines.map((l) => l.invoice.customer_id) } } });
    return { heat, raw_lots: start, finished_lots: lots, shipments: invLines.map((l) => ({ invoice: l.invoice.doc_no, customer: custs.find((c) => c.id === l.invoice.customer_id)?.name, qty: l.qty })) };
  }
}

// ───────────── Purchase ─────────────
@Controller('purchase')
export class PurchaseController {
  constructor(readonly prisma: PrismaService, private readonly purchase: PurchaseService, private readonly clock: Clock, private readonly rfq: RfqService) {}

  @Post('rfqs') @Permission('purchase_order', 'create')
  createRfq(@Body() body: unknown) {
    const b = parse(z.object({ indent_id: uuid.optional(), deadline: dateStr, vendor_ids: z.array(uuid).min(1), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive() })).min(1) }), body);
    return this.prisma.tx((tx) => this.rfq.create(tx, actor().companyId, b));
  }

  @Get('rfqs') @Permission('purchase_order', 'view')
  rfqs(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('rfq', ['doc_no', 'doc_date', 'status', 'created_at', 'deadline'], ['doc_no']).call(this, q, res);
  }

  @Post('rfqs/:id/quotes') @Permission('purchase_order', 'create')
  quote(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ vendor_id: uuid, item_id: uuid, rate_paise: paise, lead_time_days: z.coerce.number().int().min(0), freight_paise: paise.optional() }), body);
    return this.prisma.tx((tx) => this.rfq.quote(tx, id, b));
  }

  @Get('rfqs/:id/comparison') @Permission('purchase_order', 'view')
  comparison(@Param('id') id: string) {
    return this.rfq.comparison(id);
  }

  @Post('rfqs/:id/award') @Permission('purchase_order', 'create')
  award(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ vendor_id: uuid, plant_id: uuid }), body);
    assertPlantScope(actor(), b.plant_id);
    return this.prisma.tx((tx) => this.rfq.award(tx, id, b.vendor_id, b.plant_id));
  }

  @Post('indents') @Permission('indent', 'create')
  indent(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, doc_date: dateStr, required_by: dateStr.optional(), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), uom: z.string().optional() })).min(1) }), body);
    assertPlantScope(actor(), b.plant_id);
    return this.prisma.tx((tx) => this.purchase.createIndent(tx, actor().companyId, b));
  }

  @Get('indents') @Permission('indent', 'view')
  indents(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('indent', [...DOC_SORT, 'origin', 'value_paise'], ['doc_no']).call(this, q, res);
  }

  /** Indent with its lines and the POs raised against them (indent detail and PO-from-indent screens). */
  @Get('indents/:id') @Permission('indent', 'view')
  async indentGet(@Param('id') id: string) {
    const i = await this.prisma.indent.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const orders = await this.prisma.purchase_order.findMany({ where: { company_id: i.company_id, lines: { some: { indent_line_id: { in: i.lines.map((l) => l.id) } } } }, select: { id: true, doc_no: true, doc_date: true, status: true, vendor_id: true, total_paise: true }, orderBy: { doc_date: 'asc' } });
    return { ...i, lines: await withNames(this.prisma, i.lines), orders: await withNames(this.prisma, orders) };
  }

  @Post('orders') @Permission('purchase_order', 'create')
  po(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, vendor_id: uuid, doc_date: dateStr, payment_terms: z.string().optional(), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), rate_paise: paise, due_date: dateStr, indent_line_id: uuid.optional(), gst_percent: z.coerce.number().optional() })).min(1) }), body);
    assertPlantScope(actor(), b.plant_id);
    return this.prisma.tx((tx) => this.purchase.createPo(tx, actor().companyId, b));
  }

  @Get('orders') @Permission('purchase_order', 'view')
  pos(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('purchase_order', [...DOC_SORT, 'vendor_id', 'total_paise'], ['doc_no']).call(this, q, res);
  }

  @Get('orders/:id') @Permission('purchase_order', 'view')
  async poGet(@Param('id') id: string) {
    const a = actor();
    const po = await this.prisma.purchase_order.findFirstOrThrow({ where: { id, company_id: a.companyId }, include: { lines: true } });
    // PO detail screen: names, the GRNs received against it and (for bill viewers) the bills booked against it.
    const lineIds = po.lines.map((l) => l.id);
    const grns = await this.prisma.grn.findMany({ where: { company_id: a.companyId, lines: { some: { po_line_id: { in: lineIds } } } }, select: { id: true, doc_no: true, doc_date: true, status: true, vendor_invoice_no: true }, orderBy: { doc_date: 'asc' } });
    const seeBills = !!can(a, 'vendor_bill', 'view');
    const billLines = seeBills ? await this.prisma.vendor_bill_line.findMany({ where: { po_line_id: { in: lineIds }, bill: { kind: { not: 'debit_note' } } }, select: { po_line_id: true, qty: true } }) : [];
    const bills = seeBills ? await this.prisma.vendor_bill.findMany({ where: { company_id: a.companyId, kind: { not: 'debit_note' }, OR: [{ po_id: po.id }, { lines: { some: { po_line_id: { in: lineIds } } } }] }, select: { id: true, doc_no: true, doc_date: true, status: true, match_status: true, vendor_invoice_no: true, total_paise: true }, orderBy: { doc_date: 'asc' } }) : [];
    const lines = (await withNames(this.prisma, po.lines)).map((l: any) => ({ ...l, billed_qty: billLines.filter((b) => b.po_line_id === l.id).reduce((s, b) => s + Number(b.qty), 0) }));
    const [named] = await withNames(this.prisma, [po]);
    return { ...named, lines, grns, bills };
  }

  @Post('orders/:id/send') @Permission('purchase_order', 'edit')
  send(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.purchase.send(tx, id));
  }

  @Post('orders/:id/acknowledge') @Permission('purchase_order', 'edit')
  ack(@Param('id') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.purchase.acknowledge(tx, id, body?.committed_date));
  }

  @Post('bills') @Permission('vendor_bill', 'create')
  bill(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, vendor_id: uuid, vendor_invoice_no: z.string(), vendor_invoice_date: dateStr, acceptance_date: dateStr.optional(), doc_date: dateStr, lines: z.array(z.object({ grn_line_id: uuid, qty: z.coerce.number().positive(), rate_paise: paise })).min(1) }), body);
    return this.prisma.tx((tx) => this.purchase.bookBill(tx, actor().companyId, b));
  }

  @Post('bills/:id/release') @Permission('vendor_bill', 'approve')
  release(@Param('id') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.purchase.releaseBill(tx, id, body?.note));
  }

  @Get('bills') @Permission('vendor_bill', 'view')
  bills(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('vendor_bill', [...DOC_SORT, 'vendor_id', 'due_date', 'match_status', 'kind', 'total_paise'], ['doc_no', 'vendor_invoice_no']).call(this, q, res);
  }

  /** GRN lines of a vendor not yet fully billed, with PO rate and accepted qty (vendor bill entry screen). */
  @Get('billable') @Permission('vendor_bill', 'create')
  async billable(@Query() q: unknown) {
    const b = parse(z.object({ vendor_id: uuid }), q);
    const grnLines = await this.prisma.grn_line.findMany({ where: { grn: { company_id: actor().companyId, vendor_id: b.vendor_id } }, include: { grn: { select: { id: true, doc_no: true, doc_date: true, plant_id: true, vendor_invoice_no: true } } }, orderBy: { grn: { doc_date: 'desc' } }, take: 300 });
    const billed = await this.prisma.vendor_bill_line.findMany({ where: { grn_line_id: { in: grnLines.map((g) => g.id) }, bill: { kind: { not: 'debit_note' } } }, select: { grn_line_id: true, qty: true } });
    const poLines = await this.prisma.po_line.findMany({ where: { id: { in: grnLines.map((g) => g.po_line_id!).filter(Boolean) } }, include: { po: { select: { id: true, doc_no: true } } } });
    const rows = grnLines.map((g) => {
      const p = poLines.find((x) => x.id === g.po_line_id);
      return {
        grn_line_id: g.id, grn_id: g.grn.id, grn_no: g.grn.doc_no, grn_date: g.grn.doc_date, plant_id: g.grn.plant_id, vendor_invoice_no: g.grn.vendor_invoice_no,
        po_id: p?.po.id ?? null, po_no: p?.po.doc_no ?? null, po_line_id: g.po_line_id, item_id: g.item_id, uom: g.uom, heat_no: g.heat_no, qc_status: g.qc_status,
        received_qty: Number(g.received_qty), accepted_qty: Number(g.accepted_qty), rejected_qty: Number(g.rejected_qty),
        billed_qty: billed.filter((x) => x.grn_line_id === g.id).reduce((s, x) => s + Number(x.qty), 0),
        grn_rate_paise: g.rate_paise, po_rate_paise: p?.rate_paise ?? null, gst_percent: p ? Number(p.gst_percent) : null,
      };
    });
    return withNames(this.prisma, rows.filter((r) => r.billed_qty < r.received_qty - 1e-9));
  }

  @Get('bills/:id') @Permission('vendor_bill', 'view')
  async billGet(@Param('id') id: string) {
    const b = await this.prisma.vendor_bill.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const [named] = await withNames(this.prisma, [b]);
    const lines = await withNames(this.prisma, b.lines);
    return { ...named, lines };
  }

  @Post('payments') @Permission('payment', 'create')
  pay(@Body() body: unknown) {
    const b = parse(z.object({ vendor_id: uuid, bank_ledger_id: uuid, doc_date: dateStr, reference: z.string().optional(), allocations: z.array(z.object({ bill_id: uuid, amount_paise: paise })).min(1) }), body);
    return this.prisma.tx((tx) => this.purchase.pay(tx, actor().companyId, b));
  }

  @Get('payment-proposal') @Permission('payment', 'view')
  proposal(@Query('up_to') upTo?: string) {
    return this.purchase.proposal(actor().companyId, upTo ? d(upTo) : new Date(this.clock.now().getTime() + 15 * 86400000));
  }
}

// ───────────── Quality ─────────────
@Controller('quality')
export class QualityController {
  constructor(readonly prisma: PrismaService, private readonly quality: QualityService, private readonly capa: CapaService) {}

  @Post('complaints') @Permission('complaint', 'create')
  complaint(@Body() body: unknown) {
    const b = parse(z.object({ customer_id: uuid, item_id: uuid.optional(), invoice_id: uuid.optional(), description: z.string().min(5), doc_date: dateStr }), body);
    return this.prisma.tx((tx) => this.capa.logComplaint(tx, actor().companyId, b));
  }

  @Get('complaints') @Permission('complaint', 'view')
  complaints(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('customer_complaint', ['doc_no', 'doc_date', 'status', 'created_at', 'customer_id'], ['doc_no', 'description']).call(this, q, res);
  }

  @Post('complaints/:cid/contain') @Permission('complaint', 'approve')
  contain(@Param('cid') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.capa.contain(tx, id, body?.action));
  }

  @Post('capas') @Permission('ncr', 'approve')
  openCapa(@Body() body: unknown) {
    const b = parse(z.object({ ncr_id: uuid.optional(), complaint_id: uuid.optional(), root_cause: z.string().min(3), action: z.string().min(3), owner_user_id: uuid.optional(), due_date: dateStr }), body);
    return this.prisma.tx((tx) => this.capa.open(tx, actor().companyId, b));
  }

  @Get('capas') @Permission('ncr', 'view')
  capas(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('capa', ['doc_no', 'status', 'created_at', 'due_date'], ['doc_no', 'action', 'root_cause']).call(this, q, res);
  }

  @Post('capas/:cid/done') @Permission('ncr', 'approve')
  capaDone(@Param('cid') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.capa.actionDone(tx, id, body?.effectiveness_days ?? 30));
  }

  @Post('capas/:cid/verify') @Permission('ncr', 'approve')
  capaVerify(@Param('cid') id: string, @Body() body: unknown) {
    const b = parse(z.object({ effective: z.boolean(), note: z.string() }), body);
    return this.prisma.tx((tx) => this.capa.verify(tx, id, b.effective, b.note));
  }

  @Get('queue') @Permission('inspection', 'view')
  async queue() {
    const a = actor();
    const grn = await this.prisma.grn_line.findMany({ where: { qc_status: 'hold', grn: { company_id: a.companyId } }, include: { grn: true } });
    const wos = await this.prisma.work_order.findMany({ where: { company_id: a.companyId, fg_lot_id: { not: null }, status: { in: ['in_progress', 'released'] } } });
    return { incoming: grn, final: wos };
  }

  @Post('inspections') @Permission('inspection', 'create')
  inspect(@Body() body: unknown) {
    const b = parse(z.object({ ref_type: z.enum(['grn_line', 'work_order']), ref_id: uuid, doc_date: dateStr, accepted_qty: z.coerce.number().min(0), rejected_qty: z.coerce.number().min(0), defect: z.string().optional(), readings: z.array(z.object({ char_id: uuid.optional(), parameter: z.string(), value: z.coerce.number().optional(), ok: z.boolean().optional(), instrument_id: uuid.optional() })).optional() }), body);
    return this.prisma.tx((tx) => this.quality.inspect(tx, actor().companyId, b));
  }

  @Get('ncrs') @Permission('ncr', 'view')
  ncrs(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('ncr', [...DOC_SORT, 'disposition', 'vendor_id'], ['doc_no', 'defect']).call(this, q, res);
  }

  @Post('ncrs/:id/disposition') @Permission('ncr', 'approve')
  disposition(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ disposition: z.enum(['rework', 'scrap', 'return_to_vendor', 'use_as_is']) }), body);
    return this.prisma.tx((tx) => this.quality.disposition(tx, id, b.disposition));
  }

  /** Calibration record moves the instrument's due date; a failed calibration takes it out of use. */
  @Post('instruments/:iid/calibrations') @Permission('instrument', 'edit')
  async calibrate(@Param('iid') iid: string, @Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ calibrated_on: dateStr, next_due: dateStr, result: z.enum(['pass', 'fail']), certificate_file_id: uuid.optional() }), body);
    if (b.next_due <= b.calibrated_on) fail('next_due', 'Next due date must be after the calibration date', 'next_due');
    return this.prisma.tx(async (tx) => {
      const ins = await tx.instrument.findFirstOrThrow({ where: { id: iid, company_id: a.companyId } });
      const rec = await tx.calibration_record.create({ data: { company_id: a.companyId, instrument_id: ins.id, calibrated_on: d(b.calibrated_on), next_due: d(b.next_due), result: b.result, certificate_file_id: b.certificate_file_id } });
      await tx.instrument.update({ where: { id: ins.id }, data: b.result === 'pass' ? { calibration_due: d(b.next_due), status: 'active' } : { status: 'out_of_service' } });
      return rec;
    });
  }

  @Get('instruments') @Permission('instrument', 'view')
  instruments() {
    return this.prisma.instrument.findMany({ where: { company_id: actor().companyId }, orderBy: { calibration_due: 'asc' } });
  }

  @Get('test-certificate/:lotId') @Permission('inspection', 'view')
  tc(@Param('lotId') lotId: string) {
    return this.quality.testCertificate(lotId);
  }
}

// ───────────── Sales ─────────────
@Controller('sales')
export class SalesController {
  constructor(readonly prisma: PrismaService, private readonly sales: SalesService) {}

  @Post('enquiries') @Permission('enquiry', 'create')
  enquiry(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, customer_id: uuid, doc_date: dateStr, channel: z.string().optional(), required_by: dateStr.optional(), lines: z.array(z.object({ item_id: uuid.optional(), description: z.string(), qty: z.coerce.number().positive(), uom: z.string() })).min(1) }), body);
    return this.prisma.tx((tx) => this.sales.createEnquiry(tx, actor().companyId, b));
  }

  @Get('enquiries') @Permission('enquiry', 'view')
  enquiries(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('enquiry', [...DOC_SORT, 'customer_id'], ['doc_no']).call(this, q, res);
  }

  @Get('enquiries/:id') @Permission('enquiry', 'view')
  async enquiryGet(@Param('id') id: string) {
    const e = await this.prisma.enquiry.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const quotations = await this.prisma.quotation.findMany({ where: { enquiry_id: id }, orderBy: { created_at: 'desc' } });
    return { ...e, quotations };
  }

  @Post('cost-sheets') @Permission('cost_sheet', 'create')
  costSheet(@Body() body: unknown) {
    const b = parse(z.object({ item_id: uuid, enquiry_line_id: uuid.optional(), customer_id: uuid.optional(), quantity: z.coerce.number().positive(), overrides: z.any().optional() }), body);
    return this.prisma.tx((tx) => this.sales.saveCostSheet(tx, actor().companyId, b));
  }

  @Post('quotations') @Permission('quotation', 'create')
  quotation(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, customer_id: uuid, enquiry_id: uuid.optional(), doc_date: dateStr, valid_days: z.number().int().optional(), payment_terms: z.string().optional(), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), rate_paise: paise.optional(), delivery_date: dateStr, cost_sheet_id: uuid.optional() })).min(1) }), body);
    return this.prisma.tx((tx) => this.sales.createQuotation(tx, actor().companyId, b));
  }

  @Get('quotations') @Permission('quotation', 'view')
  quotations(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('quotation', [...DOC_SORT, 'customer_id', 'total_paise'], ['doc_no']).call(this, q, res);
  }

  @Get('quotations/:id') @Permission('quotation', 'view')
  async quotationGet(@Param('id') id: string) {
    const q = await this.prisma.quotation.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const sheets = await this.prisma.cost_sheet.findMany({ where: { id: { in: q.lines.map((l) => l.cost_sheet_id!).filter(Boolean) } } });
    const showCost = !!can(actor(), 'cost_sheet', 'view');
    return { ...q, cost_sheets: showCost ? sheets : [] };
  }

  @Post('quotations/:id/send') @Permission('quotation', 'edit')
  send(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.sales.sendQuotation(tx, id));
  }

  @Post('customer-pos') @Permission('sales_order', 'create')
  cpo(@Body() body: unknown) {
    const b = parse(z.object({ customer_id: uuid, quotation_id: uuid.optional(), po_no: z.string(), po_date: dateStr, payment_terms: z.string().optional(), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), rate_paise: paise, gst_percent: z.coerce.number(), delivery_date: dateStr })).min(1) }), body);
    return this.prisma.tx((tx) => this.sales.capturePo(tx, actor().companyId, b));
  }

  @Get('customer-pos') @Permission('sales_order', 'view')
  customerPos(@Query() q: any) {
    const b = parse(z.object({ quotation_id: uuid.optional() }), q ?? {});
    return this.prisma.customer_po.findMany({ where: { company_id: actor().companyId, ...(b.quotation_id ? { quotation_id: b.quotation_id } : {}) }, orderBy: { created_at: 'desc' }, take: 50 });
  }

  @Post('customer-pos/:id/order') @Permission('sales_order', 'create')
  order(@Param('id') id: string, @Body() body: any) {
    const b = parse(z.object({ plant_id: uuid, override_mismatch: z.boolean().default(false) }), body);
    if (b.override_mismatch && !can(actor(), 'sales_order', 'approve')) fail('forbidden', 'Only an approver can accept a mismatched PO');
    return this.prisma.tx((tx) => this.sales.createOrderFromPo(tx, actor().companyId, id, b.plant_id, b.override_mismatch));
  }

  @Get('orders') @Permission('sales_order', 'view')
  orders(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('sales_order', [...DOC_SORT, 'customer_id', 'total_paise', 'promised_date', 'at_risk'], ['doc_no']).call(this, q, res);
  }

  @Get('orders/:id') @Permission('sales_order', 'view')
  timeline(@Param('id') id: string) {
    return this.sales.timeline(id);
  }

  @Get('customers/:id/360') @Permission('customer', 'view')
  async c360(@Param('id') id: string) {
    const a = actor();
    const c = await this.prisma.customer.findFirstOrThrow({ where: { id, company_id: a.companyId } });
    const [orders, invoices, complaints, enquiries] = await Promise.all([
      this.prisma.sales_order.findMany({ where: { customer_id: id }, orderBy: { doc_date: 'desc' }, take: 20 }),
      this.prisma.invoice.findMany({ where: { customer_id: id }, orderBy: { doc_date: 'desc' }, take: 20 }),
      this.prisma.customer_complaint.findMany({ where: { customer_id: id }, take: 20 }),
      this.prisma.enquiry.findMany({ where: { customer_id: id }, orderBy: { doc_date: 'desc' }, take: 20 }),
    ]);
    const exposure = await this.prisma.tx((tx) => this.sales.creditExposure(tx, id, new Date()));
    return { customer: c, orders, invoices, complaints, enquiries, exposure };
  }
}

// ───────────── Planning ─────────────
@Controller('planning')
export class PlanningController {
  constructor(readonly prisma: PrismaService, private readonly planning: PlanningService) {}

  @Post('mrp') @Permission('mrp_run', 'create')
  mrp(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid }), body);
    return this.prisma.tx((tx) => this.planning.runMrp(tx, actor().companyId, b.plant_id, 'manual'));
  }

  @Get('mrp') @Permission('mrp_run', 'view')
  runs() {
    return this.prisma.mrp_run.findMany({ where: { company_id: actor().companyId }, orderBy: { started_at: 'desc' }, take: 20 });
  }

  @Get('board') @Permission('schedule', 'view')
  board(@Query('plant_id') plantId: string, @Query('from') from: string, @Query('to') to: string) {
    return this.planning.board(actor().companyId, plantId, new Date(from), new Date(to));
  }

  @Get('capacity') @Permission('schedule', 'view')
  capacity(@Query('plant_id') plantId: string, @Query('from') from: string, @Query('to') to: string) {
    return this.planning.capacity(actor().companyId, plantId, new Date(from), new Date(to));
  }

  @Post('schedule') @Permission('schedule', 'edit')
  schedule(@Body() body: unknown) {
    const b = parse(z.object({ job_card_id: uuid, machine_id: uuid, start_at: z.string().datetime({ offset: true }) }), body);
    return this.prisma.tx((tx) => this.planning.schedule(tx, actor().companyId, { ...b, start_at: new Date(b.start_at) }));
  }
}

// ───────────── Production / shop floor ─────────────
@Controller('production')
export class ProductionController {
  constructor(readonly prisma: PrismaService, private readonly production: ProductionService, private readonly clock: Clock) {}

  @Post('work-orders') @Permission('work_order', 'create')
  create(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, item_id: uuid, qty: z.coerce.number().positive(), planned_start: dateStr.optional(), planned_end: dateStr.optional(), sales_order_id: uuid.optional() }), body);
    return this.prisma.tx((tx) => this.production.createWorkOrder(tx, actor().companyId, b));
  }

  @Get('work-orders') @Permission('work_order', 'view')
  list(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('work_order', [...DOC_SORT, 'item_id', 'planned_start', 'sales_order_id'], ['doc_no']).call(this, q, res);
  }

  @Get('work-orders/:id') @Permission('work_order', 'view')
  get(@Param('id') id: string) {
    return this.prisma.work_order.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { materials: true, job_cards: { orderBy: { seq: 'asc' } } } });
  }

  @Post('work-orders/:id/release') @Permission('work_order', 'approve')
  release(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.production.release(tx, id));
  }

  @Post('work-orders/:id/close') @Permission('work_order', 'approve')
  close(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.production.close(tx, id));
  }

  @Get('job-cards/qr/:token') @Permission('job_card', 'view')
  byQr(@Param('token') token: string) {
    return this.production.jobCardByQr(token);
  }

  @Get('job-cards') @Permission('job_card', 'view')
  cards(@Query('status') status?: string, @Query('machine_id') machine?: string) {
    return this.prisma.job_card.findMany({ where: { company_id: actor().companyId, ...(status ? { status } : { status: { in: ['ready', 'running', 'paused'] } }), ...(machine ? { machine_id: machine } : {}) }, include: { work_order: { select: { doc_no: true, item_id: true, qty: true } } }, orderBy: [{ planned_start: 'asc' }, { seq: 'asc' }], take: 200 });
  }

  @Post('job-cards/:id/start') @Permission('job_card', 'edit')
  start(@Param('id') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.production.start(tx, id, body?.machine_id));
  }

  @Post('job-cards/:id/pause') @Permission('job_card', 'edit')
  pause(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.production.pause(tx, id));
  }

  /** Operator entry; also the target of the offline queue sync (idempotent by client_entry_id). */
  @Post('entries') @Permission('job_card', 'edit')
  entry(@Body() body: unknown) {
    const b = parse(z.object({ job_card_id: uuid, client_entry_id: z.string().optional(), operator_id: uuid.optional(), machine_id: uuid.optional(), start_at: z.string().datetime({ offset: true }), end_at: z.string().datetime({ offset: true }), good_qty: z.coerce.number().min(0), rework_qty: z.coerce.number().min(0).optional(), reject_qty: z.coerce.number().min(0).optional(), reject_reason: z.string().optional(), complete: z.boolean().optional() }), body);
    return this.prisma.tx((tx) => this.production.recordEntry(tx, actor().companyId, { ...b, operator_id: b.operator_id, start_at: new Date(b.start_at), end_at: new Date(b.end_at) }));
  }

  /** Batch sync of queued offline entries; each is idempotent. */
  @Post('sync') @Permission('job_card', 'edit')
  async sync(@Body() body: unknown) {
    const b = parse(z.object({ entries: z.array(z.any()).max(200) }), body);
    const results = [];
    for (const e of b.entries) {
      try {
        if (e.kind === 'downtime') results.push({ id: e.client_entry_id, ok: true, r: await this.downtime(e) });
        else if (e.kind === 'start' || e.kind === 'pause') {
          // Replays are harmless: starting a running card or pausing a paused one is skipped.
          const jc = await this.prisma.job_card.findFirstOrThrow({ where: { id: e.job_card_id, company_id: actor().companyId } });
          const skip = (e.kind === 'start' && jc.status === 'running') || (e.kind === 'pause' && jc.status === 'paused');
          const r = skip ? { skipped: true } : await this.prisma.tx((tx) => (e.kind === 'start' ? this.production.start(tx, jc.id, e.machine_id) : this.production.pause(tx, jc.id)));
          results.push({ id: e.client_entry_id, ok: true, r });
        }
        else results.push({ id: e.client_entry_id, ok: true, r: await this.entry(e) });
      } catch (err: any) {
        results.push({ id: e.client_entry_id, ok: false, error: err?.message });
      }
    }
    return { results };
  }

  @Post('downtime') @Permission('job_card', 'edit')
  downtime(@Body() body: unknown) {
    const b = parse(z.object({ machine_id: uuid, job_card_id: uuid.optional(), reason_code: z.enum(['breakdown', 'no_material', 'no_operator', 'setup', 'power', 'quality', 'other']), start_at: z.string().datetime({ offset: true }), end_at: z.string().datetime({ offset: true }).optional(), note: z.string().optional(), client_entry_id: z.string().optional() }), body);
    return this.prisma.tx((tx) => this.production.downtime(tx, actor().companyId, { ...b, start_at: new Date(b.start_at), end_at: b.end_at ? new Date(b.end_at) : undefined }));
  }

  /** Downtime still running (no end time), newest first: the list a supervisor ends from. */
  @Get('downtime') @Permission('job_card', 'view')
  async openDowntime(@Query('plant_id') plantId?: string) {
    const a = actor();
    const rows = await this.prisma.downtime_entry.findMany({ where: { company_id: a.companyId, end_at: null, ...(plantId ? { machine_id: { in: (await this.prisma.machine.findMany({ where: { company_id: a.companyId, plant_id: plantId }, select: { id: true } })).map((m) => m.id) } } : {}) }, orderBy: { start_at: 'desc' }, take: 100 });
    const tickets = await this.prisma.breakdown_ticket.findMany({ where: { downtime_entry_id: { in: rows.map((r) => r.id) } }, select: { downtime_entry_id: true, doc_no: true } });
    return rows.map((r) => ({ ...r, breakdown_doc_no: tickets.find((t) => t.downtime_entry_id === r.id)?.doc_no ?? null }));
  }

  @Post('downtime/:id/end') @Permission('job_card', 'edit')
  async endDowntime(@Param('id') id: string) {
    await this.prisma.downtime_entry.findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    return this.prisma.tx((tx) => this.production.endDowntime(tx, id, this.clock.now()));
  }

  @Get('oee/:machineId') @Permission('work_order', 'view')
  oee(@Param('machineId') machineId: string, @Query('date') date?: string) {
    return this.production.oee(actor().companyId, machineId, date ?? istDate(this.clock.now()));
  }

  @Post('handovers') @Permission('job_card', 'edit')
  async handover(@Body() body: unknown) {
    const a = actor();
    const b = parse(z.object({ plant_id: uuid, shift_code: z.string(), date: dateStr, notes: z.string().min(3) }), body);
    assertPlantScope(a, b.plant_id);
    return this.prisma.shift_handover.create({ data: { company_id: a.companyId, plant_id: b.plant_id, shift_code: b.shift_code, date: d(b.date), notes: b.notes, created_by: a.userId } });
  }

  @Get('handovers') @Permission('job_card', 'view')
  handovers(@Query('plant_id') plantId: string) {
    return this.prisma.shift_handover.findMany({ where: { company_id: actor().companyId, plant_id: plantId }, orderBy: { created_at: 'desc' }, take: 30 });
  }

  /** Supervisor live board / shop-floor display: machines with current job and status. */
  @Get('live') @Permission('work_order', 'view')
  async live(@Query('plant_id') plantId?: string) {
    const a = actor();
    const machines = await this.prisma.machine.findMany({ where: { company_id: a.companyId, ...(plantId ? { plant_id: plantId } : {}) }, orderBy: { code: 'asc' } });
    const running = await this.prisma.job_card.findMany({ where: { company_id: a.companyId, status: { in: ['running', 'paused', 'ready'] }, machine_id: { in: machines.map((m) => m.id) } }, include: { work_order: { select: { doc_no: true, qty: true, item_id: true } } } });
    const items = await this.prisma.item.findMany({ where: { id: { in: running.map((j) => j.work_order.item_id) } }, select: { id: true, code: true, name: true } });
    const withItem = running.map((j) => ({ ...j, item_code: items.find((i) => i.id === j.work_order.item_id)?.code, item_name: items.find((i) => i.id === j.work_order.item_id)?.name }));
    return machines.map((m) => ({ ...m, jobs: withItem.filter((j) => j.machine_id === m.id) }));
  }
}

// ───────────── Job work ─────────────
@Controller('jobwork')
export class JobworkController {
  constructor(readonly prisma: PrismaService, private readonly jw: JobworkService) {}

  @Post('challans') @Permission('jobwork_challan', 'create')
  create(@Body() body: unknown) {
    const b = parse(z.object({ plant_id: uuid, vendor_id: uuid, process: z.string(), rate_per_unit_paise: paise.optional(), expected_days: z.number().int().optional(), doc_date: dateStr, goods_kind: z.enum(['inputs', 'capital_goods']).optional(), lines: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive(), lot_id: uuid.optional() })).min(1) }), body);
    return this.prisma.tx((tx) => this.jw.createChallan(tx, actor().companyId, b));
  }

  @Get('challans') @Permission('jobwork_challan', 'view')
  list(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('jobwork_challan', [...DOC_SORT, 'vendor_id', 'expected_return'], ['doc_no', 'process']).call(this, q, res);
  }

  @Get('challans/:id') @Permission('jobwork_challan', 'view')
  get(@Param('id') id: string) {
    return this.prisma.jobwork_challan.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
  }

  @Post('challans/:id/send') @Permission('jobwork_challan', 'edit')
  send(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.jw.send(tx, id));
  }

  @Post('receipts') @Permission('jobwork_challan', 'edit')
  receive(@Body() body: unknown) {
    const b = parse(z.object({ challan_line_id: uuid, doc_date: dateStr, qty_received: z.coerce.number().min(0), process_loss: z.coerce.number().min(0).optional(), scrap_returned: z.coerce.number().min(0).optional() }), body);
    return this.prisma.tx((tx) => this.jw.receive(tx, actor().companyId, b));
  }

  @Post('challans/:id/close') @Permission('jobwork_challan', 'approve')
  close(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.jw.close(tx, id));
  }

  @Post('bills') @Permission('vendor_bill', 'create')
  bill(@Body() body: unknown) {
    const b = parse(z.object({ challan_id: uuid, vendor_invoice_no: z.string(), doc_date: dateStr, qty: z.coerce.number().positive(), rate_per_unit_paise: paise.optional() }), body);
    return this.prisma.tx((tx) => this.jw.bill(tx, actor().companyId, b));
  }

  @Get('at-vendor') @Permission('jobwork_challan', 'view')
  atVendor() {
    return this.jw.atVendor(actor().companyId);
  }

  @Get('itc04') @Permission('jobwork_challan', 'export')
  itc04(@Query('from') from: string, @Query('to') to: string) {
    return this.jw.itc04(actor().companyId, d(from), d(to));
  }
}

// ───────────── Maintenance ─────────────
@Controller('maintenance')
export class MaintenanceController {
  constructor(readonly prisma: PrismaService, private readonly mnt: MaintenanceService) {}

  @Post('breakdowns') @Permission('breakdown_ticket', 'create')
  report(@Body() body: unknown) {
    const b = parse(z.object({ machine_id: uuid, symptom: z.string().min(3), photo_file_id: uuid.optional() }), body);
    return this.prisma.tx((tx) => this.mnt.reportBreakdown(tx, actor().companyId, b));
  }

  @Get('breakdowns') @Permission('breakdown_ticket', 'view')
  list(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('breakdown_ticket', ['doc_no', 'status', 'reported_at', 'machine_id'], ['doc_no', 'symptom']).call(this, q, res);
  }

  @Post('breakdowns/:id/attend') @Permission('breakdown_ticket', 'edit')
  attend(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.mnt.attend(tx, id));
  }

  @Post('breakdowns/:id/close') @Permission('breakdown_ticket', 'edit')
  close(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ cause: z.string(), spares: z.array(z.object({ item_id: uuid, qty: z.coerce.number().positive() })).optional() }), body);
    return this.prisma.tx((tx) => this.mnt.close(tx, id, b.cause, b.spares));
  }

  @Get('pm') @Permission('pm_schedule', 'view')
  pm() {
    return this.prisma.pm_schedule.findMany({ where: { company_id: actor().companyId }, orderBy: { next_due: 'asc' } });
  }

  @Post('pm/:id/complete') @Permission('pm_schedule', 'edit')
  completePm(@Param('id') id: string) {
    return this.prisma.tx((tx) => this.mnt.completePm(tx, id));
  }

  @Get('reliability/:machineId') @Permission('breakdown_ticket', 'view')
  reliability(@Param('machineId') id: string, @Query('from') from: string, @Query('to') to: string) {
    return this.mnt.reliability(id, d(from), d(to));
  }

  @Get('tools') @Permission('tool', 'view')
  tools() {
    return this.prisma.tool.findMany({ where: { company_id: actor().companyId }, orderBy: { code: 'asc' } });
  }
}

// ───────────── Dispatch & e-invoice ─────────────
@Controller('dispatch')
export class DispatchController {
  constructor(readonly prisma: PrismaService, private readonly dispatch: DispatchService, private readonly einvoice: EinvoiceService, private readonly printer: InvoicePrintService, private readonly audit: AuditService) {}

  /**
   * Tax invoice / credit note as PDF (server-side HTML → PDF from the print template).
   * Blocked without an IRN when e-invoicing applies, unless the user holds invoice:print_without_irn.
   * ?copy=original|duplicate|triplicate sets the copy label printed on top.
   */
  @Get('invoices/:id/pdf') @Permission('invoice', 'print')
  async pdf(@Param('id') id: string, @Query('copy') copy: string | undefined, @Res() res: any) {
    await this.dispatch.assertPrintable(id, !!can(actor(), 'invoice', 'print_without_irn'));
    const label = { duplicate: 'DUPLICATE FOR TRANSPORTER', triplicate: 'TRIPLICATE FOR SUPPLIER' }[copy ?? ''] ?? 'ORIGINAL FOR RECIPIENT';
    const { pdf, docNo } = await this.printer.pdfBuffer(id, { copyLabel: label });
    await this.prisma.tx((tx) => this.audit.record(tx, 'invoice', id, 'print', undefined, { copy: label, bytes: pdf.length }));
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `inline; filename="${docNo.replace(/[^\w-]+/g, '-')}.pdf"`);
    res.send(pdf);
  }

  @Get('ready') @Permission('invoice', 'view')
  ready(@Query('plant_id') plantId: string) {
    return this.dispatch.ready(actor().companyId, plantId);
  }

  /** One action: invoice + stock out + postings + IRN + e-way bill. */
  @Post('invoices') @Permission('invoice', 'create')
  create(@Body() body: unknown) {
    const b = parse(z.object({ sales_order_id: uuid, doc_date: dateStr, lines: z.array(z.object({ sales_order_line_id: uuid, qty: z.coerce.number().positive(), lot_id: uuid.optional() })).min(1), transport: z.object({ distance_km: z.number().int().positive().optional(), vehicle_no: z.string().optional(), transporter_id: uuid.optional(), transporter_name: z.string().optional(), lr_no: z.string().optional() }).optional() }), body);
    return this.dispatch.dispatch(actor().companyId, b);
  }

  @Get('invoices') @Permission('invoice', 'view')
  list(@Query() q: unknown, @Res({ passthrough: true }) res: any) {
    return docList('invoice', [...DOC_SORT, 'customer_id', 'einvoice_status', 'due_date', 'total_paise', 'doc_type', 'source_id'], ['doc_no']).call(this, q, res);
  }

  @Get('invoices/:id') @Permission('invoice', 'view')
  async get(@Param('id') id: string) {
    const inv = await this.prisma.invoice.findFirstOrThrow({ where: { id, company_id: actor().companyId }, include: { lines: true } });
    const [einvoice, eway] = await Promise.all([this.prisma.einvoice.findUnique({ where: { doc_id: id } }), this.prisma.eway_bill.findMany({ where: { ref_id: id } })]);
    return { ...inv, einvoice, eway_bills: eway };
  }

  @Get('invoices/:id/print') @Permission('invoice', 'print')
  async print(@Param('id') id: string) {
    const inv = await this.dispatch.assertPrintable(id, !!can(actor(), 'invoice', 'print_without_irn'));
    const e = await this.prisma.einvoice.findUnique({ where: { doc_id: id } });
    return { invoice: inv, irn: e?.irn, signed_qr: e?.signed_qr };
  }

  @Post('invoices/:id/retry-irn') @Permission('invoice', 'edit')
  retry(@Param('id') id: string) {
    return this.einvoice.generate(id);
  }

  @Post('invoices/:id/cancel') @Permission('invoice', 'cancel')
  cancel(@Param('id') id: string, @Body() body: unknown) {
    const b = parse(z.object({ reason_code: z.enum(['1', '2', '3', '4']), remark: z.string().min(3) }), body);
    return this.dispatch.cancel(actor().companyId, id, b.reason_code, b.remark);
  }

  @Post('invoices/:id/pod') @Permission('invoice', 'edit')
  pod(@Param('id') id: string, @Body() body: any) {
    return this.prisma.tx((tx) => this.dispatch.recordPod(tx, id, body?.file_id));
  }

  @Get('einvoice/mode') @Permission('invoice', 'view')
  mode() {
    const adapter = this.einvoice.adapterName();
    return { adapter, live: adapter !== 'mock' };
  }

  @Get('einvoice/without-irn') @Permission('invoice', 'view')
  withoutIrn() {
    return this.einvoice.withoutIrn(actor().companyId);
  }
}

// ───────────── Finance ─────────────
@Controller('finance')
export class FinanceController {
  constructor(readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly notes: NotesService) {}

  /** Sales return / credit note (with IRN when e-invoicing applies). */
  @Post('credit-notes') @Permission('credit_note', 'create')
  creditNote(@Body() body: unknown) {
    const b = parse(z.object({ invoice_id: uuid, doc_date: dateStr, reason: z.string().min(3), return_to: z.enum(['qc_hold', 'rejected', 'none']), lines: z.array(z.object({ invoice_line_id: uuid, qty: z.coerce.number().positive(), rate_paise: paise.optional() })).min(1) }), body);
    return this.notes.creditNote(actor().companyId, b);
  }

  @Get('credit-notes/source/:invoiceId') @Permission('credit_note', 'create')
  creditSource(@Param('invoiceId') id: string) {
    return this.notes.creditSource(actor().companyId, id);
  }

  @Get('debit-notes/source/:billId') @Permission('vendor_bill', 'create')
  debitSource(@Param('billId') id: string) {
    return this.notes.debitSource(actor().companyId, id);
  }

  /** Purchase return / debit note against a booked bill. */
  @Post('debit-notes') @Permission('vendor_bill', 'create')
  debitNote(@Body() body: unknown) {
    const b = parse(z.object({ bill_id: uuid, doc_date: dateStr, reason: z.string().min(3), from_warehouse_id: uuid.optional(), lines: z.array(z.object({ bill_line_id: uuid, qty: z.coerce.number().positive(), lot_id: uuid.optional(), rate_paise: paise.optional(), return_goods: z.boolean().optional() })).min(1) }), body);
    return this.prisma.tx((tx) => this.notes.createDebitNote(tx, actor().companyId, b));
  }

  @Post('receipts') @Permission('payment', 'create')
  receipt(@Body() body: unknown) {
    const b = parse(z.object({ customer_id: uuid, bank_ledger_id: uuid, doc_date: dateStr, reference: z.string().optional(), tds_paise: paise.optional(), allocations: z.array(z.object({ invoice_id: uuid, amount_paise: paise })).min(1) }), body);
    return this.prisma.tx((tx) => this.finance.receive(tx, actor().companyId, b));
  }

  @Get('receivables') @Permission('invoice', 'view')
  receivables() {
    return this.finance.receivablesAgeing(actor().companyId);
  }

  @Get('payables') @Permission('vendor_bill', 'view')
  payables() {
    return this.finance.payablesAgeing(actor().companyId);
  }

  @Get('job-cost/:woId') @Permission('job_cost', 'view')
  jobCost(@Param('woId') woId: string) {
    return this.finance.jobCost(woId);
  }

  @Get('gst/outward') @Permission('invoice', 'export')
  async outward(@Query('from') from: string, @Query('to') to: string) {
    const rows = await this.prisma.invoice.findMany({ where: { company_id: actor().companyId, doc_date: { gte: d(from), lte: d(to) } }, include: { lines: true }, orderBy: { doc_date: 'asc' } });
    const hsn = new Map<string, any>();
    for (const r of rows.filter((x) => x.status === 'saved'))
      for (const l of r.lines) {
        const h = hsn.get(l.hsn) ?? { hsn: l.hsn, qty: 0, taxable_paise: 0n, cgst_paise: 0n, sgst_paise: 0n, igst_paise: 0n };
        h.qty += Number(l.qty); h.taxable_paise += l.taxable_paise; h.cgst_paise += l.cgst_paise; h.sgst_paise += l.sgst_paise; h.igst_paise += l.igst_paise;
        hsn.set(l.hsn, h);
      }
    return { invoices: rows, hsn_summary: [...hsn.values()] };
  }
}

/** GST return data (SPEC §9.1): prepare only — no direct filing in v1 (SPEC §1.3). */
@Controller('gst')
export class GstReturnsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('gstr1') @Permission('invoice', 'export')
  async gstr1(@Query('from') from: string, @Query('to') to: string) {
    const a = actor();
    const invs = await this.prisma.invoice.findMany({ where: { company_id: a.companyId, status: 'saved', doc_date: { gte: d(from), lte: d(to) } }, include: { lines: true }, orderBy: { doc_date: 'asc' } });
    const custs = await this.prisma.customer.findMany({ where: { id: { in: invs.map((i) => i.customer_id) } } });
    const irns = await this.prisma.einvoice.findMany({ where: { doc_id: { in: invs.map((i) => i.id) } } });
    const b2b = invs.map((i) => {
      const cu = custs.find((x) => x.id === i.customer_id)!;
      const rates = new Map<string, { rate: number; taxable_paise: bigint; igst_paise: bigint; cgst_paise: bigint; sgst_paise: bigint }>();
      for (const l of i.lines) {
        const k = String(Number(l.gst_percent));
        const r = rates.get(k) ?? { rate: Number(l.gst_percent), taxable_paise: 0n, igst_paise: 0n, cgst_paise: 0n, sgst_paise: 0n };
        r.taxable_paise += l.taxable_paise; r.igst_paise += l.igst_paise; r.cgst_paise += l.cgst_paise; r.sgst_paise += l.sgst_paise;
        rates.set(k, r);
      }
      return { ctin: cu.gstin, receiver: cu.name, inum: i.doc_no, idt: istDate(i.doc_date), val_paise: i.total_paise, pos: i.place_of_supply, doc_type: i.doc_type, irn: irns.find((e) => e.doc_id === i.id)?.irn ?? null, items: [...rates.values()] };
    });
    const hsn = new Map<string, any>();
    for (const i of invs) for (const l of i.lines) {
      const h = hsn.get(l.hsn) ?? { hsn: l.hsn, uqc: l.uom, qty: 0, taxable_paise: 0n, igst_paise: 0n, cgst_paise: 0n, sgst_paise: 0n };
      h.qty += Number(l.qty); h.taxable_paise += l.taxable_paise; h.igst_paise += l.igst_paise; h.cgst_paise += l.cgst_paise; h.sgst_paise += l.sgst_paise;
      hsn.set(l.hsn, h);
    }
    return { period: { from, to }, b2b, hsn: [...hsn.values()], needs_verification: true };
  }

  /** GSTR-1 in the GST portal offline-tool JSON format for one month and one GSTIN (needs CA verification). */
  @Get('gstr1/json') @Permission('invoice', 'export')
  async gstr1Json(@Query('period') period: string, @Query('gstin') gstin?: string) {
    const a = actor();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) fail('validation', 'period must be YYYY-MM');
    const reg = await this.prisma.gst_registration.findFirst({ where: { company_id: a.companyId, ...(gstin ? { gstin } : { is_default: true }) } });
    if (!reg) fail('not_found', 'No GST registration found');
    const [y, m] = period.split('-').map(Number);
    const from = `${period}-01`;
    const to = `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    const invs = await this.prisma.invoice.findMany({ where: { company_id: a.companyId, gst_registration_id: reg!.id, status: 'saved', doc_date: { gte: d(from), lte: d(to) } }, include: { lines: true }, orderBy: [{ doc_date: 'asc' }, { doc_no: 'asc' }] });
    const custs = await this.prisma.customer.findMany({ where: { id: { in: invs.map((i) => i.customer_id) } } });
    const docs = invs.map((i) => ({
      kind: (i.doc_type === 'CRN' ? 'credit_note' : i.doc_type === 'DBN' ? 'debit_note' : 'invoice') as 'invoice' | 'credit_note' | 'debit_note',
      docNo: i.doc_no, docDate: istDate(i.doc_date), totalPaise: i.total_paise, placeOfSupply: i.place_of_supply,
      customerGstin: custs.find((c) => c.id === i.customer_id)?.gstin ?? null,
      lines: i.lines.map((l) => ({ hsn: l.hsn, description: l.description, uqc: l.uom, qty: Number(l.qty), ratePercent: Number(l.gst_percent), taxablePaise: l.taxable_paise, igstPaise: l.igst_paise, cgstPaise: l.cgst_paise, sgstPaise: l.sgst_paise })),
    }));
    const { json, warnings } = buildGstr1Json({ gstin: reg!.gstin, period, docs });
    return { file_name: `GSTR1_${reg!.gstin}_${period.replace('-', '')}.json`, json, warnings, document_count: docs.length, needs_verification: true };
  }

  @Get('gstr3b') @Permission('invoice', 'export')
  async gstr3b(@Query('from') from: string, @Query('to') to: string) {
    const a = actor();
    const range = { gte: d(from), lte: d(to) };
    const out = await this.prisma.invoice.aggregate({ where: { company_id: a.companyId, status: 'saved', doc_date: range }, _sum: { taxable_paise: true, igst_paise: true, cgst_paise: true, sgst_paise: true } });
    const itc = await this.prisma.vendor_bill.aggregate({ where: { company_id: a.companyId, status: { not: 'on_hold' }, doc_date: range }, _sum: { taxable_paise: true, igst_paise: true, cgst_paise: true, sgst_paise: true } });
    const o = out._sum, i = itc._sum;
    const z = (v: bigint | null) => v ?? 0n;
    return {
      period: { from, to },
      outward_taxable: { taxable_paise: z(o.taxable_paise), igst_paise: z(o.igst_paise), cgst_paise: z(o.cgst_paise), sgst_paise: z(o.sgst_paise) },
      itc_available: { igst_paise: z(i.igst_paise), cgst_paise: z(i.cgst_paise), sgst_paise: z(i.sgst_paise) },
      net_payable: { igst_paise: z(o.igst_paise) - z(i.igst_paise), cgst_paise: z(o.cgst_paise) - z(i.cgst_paise), sgst_paise: z(o.sgst_paise) - z(i.sgst_paise) },
      note: 'Working only. Cross-utilisation of IGST/CGST/SGST credit and supplier-filed ITC reconciliation must be done before filing.',
      needs_verification: true,
    };
  }
}

// ───────────── Dashboard, WhatsApp inbound ─────────────
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dash: DashboardService) {}

  @Get() @Permission('dashboard', 'view')
  get() {
    const a = actor();
    return this.dash.get(a.companyId, a.userId);
  }

  @Post('ask') @Permission('dashboard', 'view')
  ask(@Body() body: unknown) {
    const b = parse(z.object({ q: z.string().min(2).max(300) }), body);
    return this.dash.ask(actor().companyId, b.q);
  }
}

/**
 * WhatsApp inbound webhook (SPEC §6.3): button taps "task:<id>:<action>" become task actions;
 * free text "where is SO-…" goes to the query handler. The provider signature check belongs
 * in the real adapter; the mock accepts a shared token from settings/env.
 */
/** Dates in vendor replies: 2026-12-09, 9/12, 09-12-2026, 9 Dec, Dec 9. Returns YYYY-MM-DD or null. */
export function parseReplyDate(text: string, now: Date): string | null {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const ist = new Date(now.getTime() + 330 * 60000);
  const year = ist.getUTCFullYear();
  const mk = (y: number, m: number, day: number) => {
    if (m < 1 || m > 12 || day < 1 || day > 31) return null;
    let yy = y < 100 ? 2000 + y : y;
    let dt = new Date(Date.UTC(yy, m - 1, day));
    if (dt.getUTCDate() !== day) return null;
    // A bare day/month in the past means next year.
    if (y === year && dt.getTime() < Date.UTC(year, ist.getUTCMonth(), ist.getUTCDate())) dt = new Date(Date.UTC(++yy, m - 1, day));
    return dt.toISOString().slice(0, 10);
  };
  const t = text.toLowerCase();
  let m = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) return mk(+m[1], +m[2], +m[3]);
  m = t.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/);
  if (m) return mk(m[3] ? +m[3] : year, +m[2], +m[1]);
  m = t.match(/\b(\d{1,2})\s*([a-z]{3})[a-z]*\b/);
  if (m && months.includes(m[2])) return mk(year, months.indexOf(m[2]) + 1, +m[1]);
  m = t.match(/\b([a-z]{3})[a-z]*\s*(\d{1,2})\b/);
  if (m && months.includes(m[1])) return mk(year, months.indexOf(m[1]) + 1, +m[2]);
  return null;
}

@Controller('webhooks')
export class WebhookController {
  constructor(private readonly prisma: PrismaService, private readonly engine: TaskEngine, private readonly approvals: ApprovalService, private readonly dash: DashboardService, private readonly auth: AuthService, private readonly bus: EventBus, private readonly clock: Clock) {}

  @Public() @Post('whatsapp')
  async whatsapp(@Body() body: any, @Query('token') token: string) {
    if (!process.env.WHATSAPP_WEBHOOK_TOKEN || token !== process.env.WHATSAPP_WEBHOOK_TOKEN) throw new ForbiddenException({ error: 'forbidden', message: 'Bad webhook token' });
    const b = parse(z.object({ from: z.string(), text: z.string().optional(), buttonId: z.string().optional() }), body);
    return this.inbound(b.from, b.text, b.buttonId);
  }

  /** Meta Cloud API webhook verification handshake (GET with hub.challenge). */
  @Public() @Get('whatsapp/meta')
  metaVerify(@Query('hub.mode') mode: string, @Query('hub.verify_token') verify: string, @Query('hub.challenge') challenge: string, @Res() res: any) {
    if (mode === 'subscribe' && process.env.WHATSAPP_VERIFY_TOKEN && verify === process.env.WHATSAPP_VERIFY_TOKEN) return res.status(200).type('text/plain').send(challenge);
    return res.status(403).send('forbidden');
  }

  /** Meta Cloud API inbound messages; signature checked with the app secret over the raw body. */
  @Public() @Post('whatsapp/meta')
  async metaInbound(@Req() req: any, @Body() body: any) {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (!secret || !req.rawBody || !MetaWhatsAppAdapter.verifySignature(req.rawBody, req.headers['x-hub-signature-256'], secret)) throw new ForbiddenException({ error: 'forbidden', message: 'Bad signature' });
    const replies = [];
    for (const m of MetaWhatsAppAdapter.parseWebhook(body)) {
      try {
        replies.push(await this.inbound(m.from, m.text, m.buttonId));
      } catch (e: any) {
        replies.push({ reply: e?.message ?? 'error' });
      }
    }
    return { ok: true, handled: replies.length };
  }

  /** Shared inbound handling: task button taps, vendor return dates, document questions. */
  async inbound(from: string, text?: string, buttonId?: string): Promise<{ reply: string }> {
    const b = { from, text, buttonId };
    const user = await this.prisma.user.findFirst({ where: { mobile: b.from, active: true } });
    if (!user) {
      // A vendor replying with a date commits the return date of their open challan (SPEC §8.8).
      const vendor = await this.prisma.vendor.findFirst({ where: { whatsapp: b.from } });
      const date = b.text ? parseReplyDate(b.text, this.clock.now()) : null;
      if (vendor && date) {
        const ch = await this.prisma.jobwork_challan.findFirst({ where: { vendor_id: vendor.id, status: { in: ['sent', 'partially_received'] } }, orderBy: { expected_return: 'asc' } });
        if (!ch) return { reply: 'You have no open challans with us.' };
        await this.prisma.tx(async (tx) => {
          await tx.jobwork_challan.update({ where: { id: ch.id }, data: { expected_return: d(date) } });
          const due = new Date(`${date}T17:00:00+05:30`);
          await tx.task.updateMany({ where: { entity_id: ch.id, type: 'jobwork_return', status: { in: ['open', 'acknowledged'] } }, data: { due_at: due, next_reminder_at: due } });
          await this.bus.emit(tx, { type: 'jobwork_challan.return_date_committed', companyId: ch.company_id, plantId: ch.plant_id, entityType: 'jobwork_challan', entityId: ch.id, payload: { doc_no: ch.doc_no, vendor_name: vendor.name, date, text: b.text!.slice(0, 200) } });
        });
        return { reply: `Thank you. ${ch.doc_no} expected back on ${date}.` };
      }
      return { reply: 'This number is not registered.' };
    }
    if (b.buttonId?.startsWith('task:')) {
      const [, taskId, action] = b.buttonId.split(':');
      const t = await this.prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      if (t.owner_user_id !== user.id) return { reply: 'This task is not assigned to you.' };
      if (action === 'acknowledge') await this.engine.acknowledge(taskId, user.id);
      else if (action === 'approve' || action === 'reject') {
        const a = await this.auth.loadActor(user.id);
        await this.prisma.tx((tx) => this.approvals.decide(tx, a!, (t.context as any).payload.approval_id, action));
      } else return { reply: `Open the app to ${action}.` };
      return { reply: `Done: ${action} on "${t.title}".` };
    }
    if (b.text) return { reply: (await this.dash.ask(user.company_id, b.text)).answer };
    return { reply: 'OK' };
  }
}

// ───────────── Portals (separate realm; own records only) ─────────────
@Controller('portal')
@Realm('customer', 'vendor')
export class PortalController {
  constructor(private readonly prisma: PrismaService, private readonly purchase: PurchaseService, private readonly rfqSvc: RfqService, private readonly capa: CapaService, private readonly quality: QualityService, @Inject(STORAGE) private readonly storage: StorageAdapter, private readonly bus: EventBus, private readonly printSvc: InvoicePrintService) {}

  private customer() {
    const a = actor();
    if (a.realm !== 'customer') fail('forbidden', 'Customer portal only');
    return a;
  }

  private vendor() {
    const a = actor();
    if (a.realm !== 'vendor') fail('forbidden', 'Vendor portal only');
    return a;
  }

  /** Customer downloads their own invoice / credit note PDF (only once it is a valid tax document). */
  @Get('invoices/:id/pdf')
  async invoicePdf(@Param('id') id: string, @Res() res: any) {
    const a = this.customer();
    const inv = await this.prisma.invoice.findFirstOrThrow({ where: { id, company_id: a.companyId, customer_id: a.partyId!, status: 'saved' } });
    if (inv.einvoice_status !== 'generated' && inv.einvoice_status !== 'not_applicable') fail('irn_required', 'This document is not available until its IRN is generated');
    const { pdf, docNo } = await this.printSvc.pdfBuffer(inv.id);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `inline; filename="${docNo.replace(/[^\w-]+/g, '-')}.pdf"`);
    res.send(pdf);
  }

  /** Customer statement: invoices and credit notes with running balance, plus receipts. */
  @Get('statement')
  async statement() {
    const a = this.customer();
    const docs = await this.prisma.invoice.findMany({ where: { company_id: a.companyId, customer_id: a.partyId!, status: 'saved' }, orderBy: { doc_date: 'asc' } });
    const receipts = await this.prisma.payment.findMany({ where: { company_id: a.companyId, party_type: 'customer', party_id: a.partyId! }, orderBy: { doc_date: 'asc' } });
    let bal = 0n;
    const rows = [
      ...docs.map((d) => ({ date: d.doc_date, doc: d.doc_no, kind: d.doc_type, debit_paise: d.doc_type === 'CRN' ? 0n : d.total_paise, credit_paise: d.doc_type === 'CRN' ? d.total_paise : 0n, due_date: d.due_date })),
      ...receipts.map((r) => ({ date: r.doc_date, doc: r.doc_no, kind: 'RECEIPT', debit_paise: 0n, credit_paise: r.amount_paise + r.tds_paise, due_date: null })),
    ].sort((x, y) => +x.date - +y.date).map((r) => { bal += r.debit_paise - r.credit_paise; return { ...r, balance_paise: bal }; });
    return { rows, closing_paise: bal };
  }

  /** Test certificates for lots shipped to this customer. */
  @Get('test-certificates')
  async certificates() {
    const a = this.customer();
    const lines = await this.prisma.invoice_line.findMany({ where: { invoice: { company_id: a.companyId, customer_id: a.partyId!, doc_type: 'INV', status: 'saved' }, lot_id: { not: null } }, include: { invoice: { select: { doc_no: true } } } });
    return Promise.all(lines.map(async (l) => ({ invoice: l.invoice.doc_no, ...(await this.quality.testCertificate(l.lot_id!)) })));
  }

  @Post('complaints')
  async complain(@Body() body: unknown) {
    const a = this.customer();
    const b = parse(z.object({ invoice_id: uuid.optional(), item_id: uuid.optional(), description: z.string().min(5).max(2000) }), body);
    return this.prisma.tx((tx) => this.capa.logComplaint(tx, a.companyId, { ...b, customer_id: a.partyId!, doc_date: istDate(new Date()) }));
  }

  /** Vendor: open challans, bills with payment status, and the delivery schedule of open PO lines. */
  @Get('vendor-summary')
  async vendorSummary() {
    const a = this.vendor();
    const [challans, bills, lines] = await Promise.all([
      this.prisma.jobwork_challan.findMany({ where: { company_id: a.companyId, vendor_id: a.partyId!, status: { in: ['sent', 'partially_received'] } }, include: { lines: true } }),
      this.prisma.vendor_bill.findMany({ where: { company_id: a.companyId, vendor_id: a.partyId! }, orderBy: { doc_date: 'desc' }, take: 50 }),
      this.prisma.po_line.findMany({ where: { po: { company_id: a.companyId, vendor_id: a.partyId!, status: { in: ['sent', 'acknowledged', 'partially_received'] } } }, include: { po: { select: { doc_no: true } } }, orderBy: { due_date: 'asc' } }),
    ]);
    return {
      challans: challans.map((c) => ({ doc_no: c.doc_no, process: c.process, expected_return: c.expected_return, qty_open: c.lines.reduce((s, l) => s + Number(l.qty_sent) - Number(l.qty_received) - Number(l.process_loss) - Number(l.scrap_returned), 0) })),
      bills: bills.map((b) => ({ doc_no: b.doc_no, your_invoice: b.vendor_invoice_no, kind: b.kind, total_paise: b.total_paise, paid_paise: b.paid_paise, status: b.status, due_date: b.due_date })),
      schedule: lines.map((l) => ({ po: l.po.doc_no, item_id: l.item_id, open_qty: Number(l.qty) - Number(l.received_qty), due_date: l.due_date })),
    };
  }

  /** Vendor uploads their invoice (PDF) against a PO for the accountant to book. */
  @Post('orders/:id/invoice-file')
  async invoiceFile(@Param('id') id: string, @Body() body: unknown) {
    const a = this.vendor();
    const po = await this.prisma.purchase_order.findFirstOrThrow({ where: { id, company_id: a.companyId, vendor_id: a.partyId! } });
    const b = parse(z.object({ name: z.string().min(1).max(200), data_base64: z.string().min(1).max(20_000_000) }), body);
    const buf = Buffer.from(b.data_base64, 'base64');
    if (buf.subarray(0, 4).toString() !== '%PDF') fail('file_type', 'Upload the invoice as a PDF');
    if (buf.length > 15 * 1024 * 1024) fail('file_size', 'File is larger than 15 MB');
    const fileId = randomUUID();
    const key = `${a.companyId}/${fileId.slice(0, 2)}/${fileId}`;
    await this.storage.put(key, buf, 'application/pdf');
    const f = await this.prisma.file.create({ data: { id: fileId, company_id: a.companyId, entity_type: 'purchase_order', entity_id: po.id, name: b.name.replace(/[^\w.\- ]/g, '_'), mime: 'application/pdf', size: buf.length, storage_key: key, created_by: a.userId } });
    await this.prisma.tx((tx) => this.bus.emit(tx, { type: 'vendor_invoice.uploaded', companyId: a.companyId, plantId: po.plant_id, entityType: 'purchase_order', entityId: po.id, payload: { po_no: po.doc_no, file_id: f.id } }));
    return { file_id: f.id, po: po.doc_no, size: buf.length };
  }

  @Get('orders')
  async orders() {
    const a = actor();
    if (a.realm === 'customer') return this.prisma.sales_order.findMany({ where: { company_id: a.companyId, customer_id: a.partyId! }, include: { lines: true }, orderBy: { doc_date: 'desc' } });
    return this.prisma.purchase_order.findMany({ where: { company_id: a.companyId, vendor_id: a.partyId!, status: { notIn: ['draft', 'pending_approval'] } }, include: { lines: true }, orderBy: { doc_date: 'desc' } });
  }

  @Get('documents')
  async documents() {
    const a = actor();
    if (a.realm === 'customer') return this.prisma.invoice.findMany({ where: { company_id: a.companyId, customer_id: a.partyId! }, orderBy: { doc_date: 'desc' } });
    return this.prisma.vendor_bill.findMany({ where: { company_id: a.companyId, vendor_id: a.partyId! }, orderBy: { doc_date: 'desc' } });
  }

  @Get('rfqs')
  async rfqs() {
    const a = actor();
    if (a.realm !== 'vendor') fail('forbidden', 'Only vendors see RFQs');
    return this.prisma.rfq.findMany({ where: { company_id: a.companyId, vendor_ids: { has: a.partyId! }, status: 'open' }, orderBy: { deadline: 'asc' } });
  }

  @Post('rfqs/:id/quote')
  async quote(@Param('id') id: string, @Body() body: unknown) {
    const a = actor();
    if (a.realm !== 'vendor') fail('forbidden', 'Only vendors quote');
    const b = parse(z.object({ item_id: uuid, rate_paise: paise, lead_time_days: z.coerce.number().int().min(0), freight_paise: paise.optional() }), body);
    return this.prisma.tx((tx) => this.rfqSvc.quote(tx, id, { ...b, vendor_id: a.partyId! }));
  }

  @Post('orders/:id/acknowledge')
  async ack(@Param('id') id: string, @Body() body: any) {
    const a = actor();
    if (a.realm !== 'vendor') fail('forbidden', 'Only vendors acknowledge POs');
    const po = await this.prisma.purchase_order.findFirstOrThrow({ where: { id, vendor_id: a.partyId! } });
    return this.prisma.tx((tx) => this.purchase.acknowledge(tx, po.id, body?.committed_date));
  }
}

// ───────────── Compliance ─────────────
@Controller('compliance')
export class ComplianceController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('calendar') @Permission('compliance', 'view')
  calendar() {
    return this.prisma.statutory_calendar_item.findMany({ where: { company_id: actor().companyId }, orderBy: { due_date: 'asc' } });
  }

  @Get('licences') @Permission('compliance', 'view')
  licences() {
    return this.prisma.licence.findMany({ where: { company_id: actor().companyId }, orderBy: { expiry_date: 'asc' } });
  }

  @Put('calendar/:id/done') @Permission('compliance', 'edit')
  async done(@Param('id') id: string, @Body() body: any) {
    await this.prisma.statutory_calendar_item.findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    return this.prisma.statutory_calendar_item.update({ where: { id }, data: { status: 'done', proof_file_id: body?.proof_file_id } });
  }
}

// ───────────── Import framework (Excel/CSV templates) ─────────────
@Controller('imports')
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @Get('templates') @Permission('import_job', 'view')
  templates() {
    return Object.fromEntries(Object.entries(TEMPLATES).map(([k, cols]) => [k, { columns: cols, csv: cols.map((c) => c.replace('*', '')).join(',') }]));
  }

  /** Body: { csv: "<file text>", dry_run?: boolean }. Validates every row; writes all or nothing. */
  @Post(':kind') @Permission('import_job', 'create')
  run(@Param('kind') kind: string, @Body() body: unknown) {
    const b = parse(z.object({ csv: z.string().min(1).max(5_000_000), dry_run: z.boolean().default(false) }), body);
    return this.imports.run(actor().companyId, kind as ImportKind, b.csv, b.dry_run);
  }
}

// ───────────── Report builder (SPEC §5) ─────────────
const reportSpec = z.object({
  dataset: z.string(),
  columns: z.array(z.string()).min(1),
  filters: z.array(z.object({ column: z.string(), op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in']), value: z.any() })).optional(),
  group_by: z.array(z.string()).optional(),
  sort: z.object({ column: z.string(), desc: z.boolean().optional() }).optional(),
  limit: z.number().int().positive().max(10000).optional(),
});

@Controller('reports')
export class ReportsController {
  constructor(private readonly prisma: PrismaService, private readonly reports: ReportService) {}

  @Get('datasets') @Permission('report', 'view')
  datasets() {
    return Object.entries(DATASETS).map(([key, d]) => ({ key, label: d.label, columns: Object.entries(d.columns).map(([k, c]) => ({ key: k, label: c.label, type: c.type })) }));
  }

  @Post('run') @Permission('report', 'view')
  async run(@Body() body: unknown, @Query('format') format: string, @Res({ passthrough: true }) res: any) {
    const r = await this.reports.run(actor().companyId, parse(reportSpec, body));
    if (format === 'csv') {
      res.setHeader('content-type', 'text/csv');
      res.setHeader('content-disposition', 'attachment; filename="report.csv"');
      res.send(toCsv(r.rows));
      return undefined;
    }
    return r;
  }

  @Get() @Permission('report', 'view')
  list() {
    return this.prisma.report_definition.findMany({ where: { company_id: actor().companyId }, orderBy: { name: 'asc' } });
  }

  /** Save a report; `schedule` = { channel: 'whatsapp'|'email', to_roles: string[], time: 'HH:MM' } (delivered by the daily jobs). */
  @Post() @Permission('report', 'create')
  save(@Body() body: unknown) {
    const b = parse(z.object({ name: z.string().min(2), spec: reportSpec, schedule: z.object({ channel: z.enum(['whatsapp', 'email']), to_roles: z.array(z.string()).min(1), time: z.string().regex(/^\d{2}:\d{2}$/) }).optional() }), body);
    return this.prisma.report_definition.create({ data: { company_id: actor().companyId, name: b.name, dataset: b.spec.dataset, config: b.spec as any, schedule: (b.schedule ?? null) as any } });
  }

  @Get(':id/run') @Permission('report', 'view')
  async runSaved(@Param('id') id: string) {
    const r = await this.prisma.report_definition.findFirstOrThrow({ where: { id, company_id: actor().companyId } });
    return this.reports.run(actor().companyId, r.config as any);
  }
}

// ───────────── Device ingest (machine gateway; SPEC §12) ─────────────
@Controller('integrations')
export class DeviceController {
  constructor(private readonly prisma: PrismaService, private readonly bus: EventBus) {}

  /**
   * Machine gateway push: status changes and hour meters. A "down" reading opens the downtime
   * flow (breakdown ticket via the downtime.breakdown rule); running clears it.
   * Auth: shared token per install (MACHINE_GATEWAY_TOKEN), sent as ?token=.
   */
  @Public() @Post('machine-events')
  async machineEvents(@Query('token') token: string, @Body() body: unknown) {
    if (!process.env.MACHINE_GATEWAY_TOKEN || token !== process.env.MACHINE_GATEWAY_TOKEN) throw new ForbiddenException({ error: 'forbidden', message: 'Bad gateway token' });
    const b = parse(z.object({ readings: z.array(z.object({ machineCode: z.string(), at: z.string().datetime({ offset: true }), status: z.enum(['running', 'idle', 'down']).optional(), pieceCount: z.number().int().min(0).optional(), runHours: z.number().min(0).optional() })).max(1000) }), body);
    let applied = 0;
    for (const r of b.readings) {
      const m = await this.prisma.machine.findFirst({ where: { code: r.machineCode } });
      if (!m) continue;
      await this.prisma.tx(async (tx) => {
        const data: any = {};
        if (r.runHours !== undefined && r.runHours > Number(m.run_hours)) data.run_hours = r.runHours;
        if (r.status && r.status !== m.status) {
          data.status = r.status;
          if (r.status === 'down') {
            const dt = await tx.downtime_entry.create({ data: { company_id: m.company_id, machine_id: m.id, reason_code: 'breakdown', start_at: new Date(r.at), note: 'Reported by machine gateway' } });
            await this.bus.emit(tx, { type: 'downtime.breakdown', companyId: m.company_id, plantId: m.plant_id, entityType: 'machine', entityId: m.id, payload: { machine_code: m.code, downtime_id: dt.id, note: 'Machine gateway: stopped' } });
          }
          if (r.status === 'running' && m.status === 'down') {
            await tx.downtime_entry.updateMany({ where: { machine_id: m.id, end_at: null }, data: { end_at: new Date(r.at) } });
          }
        }
        if (Object.keys(data).length) await tx.machine.update({ where: { id: m.id }, data });
        await this.bus.emit(tx, { type: 'machine.reading', companyId: m.company_id, plantId: m.plant_id, entityType: 'machine', entityId: m.id, payload: { status: r.status, piece_count: r.pieceCount, run_hours: r.runHours } });
      });
      applied++;
    }
    return { applied };
  }
}
