import { Injectable, OnModuleInit } from '@nestjs/common';
import { canCloseChallan, challanBalance, mulQtyRate, splitGst, statutoryReturnDeadline } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId, runAsSystem } from '../../common/context';
import { addDays, d, dec, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { SettingsService } from '../platform/settings.service';
import { PostingService } from '../accounts/posting.service';
import { StockService } from '../stores/stock.service';
import { StoresService } from '../stores/stores.service';
import { ProductionService } from '../production/production.service';
import { addCost, wipOf } from '../production/cost';

/**
 * Subcontracting and job work (SPEC §8.8). Two kinds of challan line:
 *  - stock lines (a lot from stores): stock moves to the vendor's at-vendor warehouse (valued);
 *  - WIP lines (outside operation of a work order): the value stays in WIP; the challan itself is
 *    the material-at-vendor ledger, valued at WIP cost per piece.
 * Every challan has a statutory return clock (settings) and must be fully explained to close.
 */
@Injectable()
export class JobworkService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly production: ProductionService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    // Challan drafted when the previous operation completes (SPEC §8.8 automations).
    this.bus.subscribe('jobwork.draft_challan', 'job_card.outside_operation_reached', async (e, tx) => {
      await runAsSystem(e.company_id, () => this.draftFromJobCard(tx, e.entity_id));
    });
  }

  async draftFromJobCard(tx: Tx, jobCardId: string) {
    const jc = await tx.job_card.findUniqueOrThrow({ where: { id: jobCardId }, include: { work_order: true } });
    const exists = await tx.jobwork_challan.findFirst({ where: { job_card_id: jc.id } });
    if (exists) return exists;
    const op = await tx.routing_operation.findFirst({ where: { routing_id: jc.work_order.routing_id!, seq: jc.seq } });
    if (!op?.jobwork_vendor_id) fail('no_vendor', `No job-work vendor on operation ${jc.operation_name}`);
    const prev = await tx.job_card.findFirst({ where: { work_order_id: jc.work_order_id, seq: { lt: jc.seq } }, orderBy: { seq: 'desc' } });
    const qty = prev ? num(prev.good_qty) : num(jc.planned_qty);
    const inProcess = num(jc.work_order.qty) - num(jc.work_order.rejected_qty);
    const value = inProcess > 0 ? (wipOf(jc.work_order.actual_cost) * BigInt(Math.round(qty * 10000))) / BigInt(Math.round(inProcess * 10000)) : 0n;
    return this.createChallan(tx, jc.company_id, { plant_id: jc.plant_id, vendor_id: op!.jobwork_vendor_id!, job_card_id: jc.id, process: jc.operation_name, rate_per_unit_paise: op!.jobwork_rate_paise, expected_days: 7, doc_date: istDate(this.clock.now()), lines: [{ item_id: jc.work_order.item_id, qty, value_paise: value }] });
  }

  async createChallan(tx: Tx, companyId: string, c: { plant_id: string; vendor_id: string; job_card_id?: string; process: string; rate_per_unit_paise?: bigint; expected_days?: number; doc_date: string; goods_kind?: 'inputs' | 'capital_goods'; lines: Array<{ item_id: string; qty: number; lot_id?: string; value_paise?: bigint }> }) {
    const docNo = await this.series.next(tx, companyId, 'jobwork_challan', c.plant_id, d(c.doc_date));
    const ch = await tx.jobwork_challan.create({
      data: {
        company_id: companyId, plant_id: c.plant_id, doc_no: docNo, doc_date: d(c.doc_date), vendor_id: c.vendor_id, job_card_id: c.job_card_id, process: c.process,
        expected_return: d(addDays(c.doc_date, c.expected_days ?? 7)), goods_kind: c.goods_kind ?? 'inputs', rate_per_unit_paise: c.rate_per_unit_paise ?? 0n, created_by: actorId(),
        lines: { create: c.lines.map((l) => ({ item_id: l.item_id, lot_id: l.lot_id, qty_sent: dec(l.qty), value_paise: l.value_paise ?? 0n })) },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, 'jobwork_challan', ch.id, 'create', undefined, ch);
    await this.bus.emit(tx, { type: 'jobwork_challan.drafted', companyId, plantId: c.plant_id, entityType: 'jobwork_challan', entityId: ch.id, payload: { doc_no: docNo, process: c.process } });
    return ch;
  }

  /** Gate out: stock lines move to the vendor location; the statutory clock starts. */
  async send(tx: Tx, challanId: string) {
    const ch = await tx.jobwork_challan.findUniqueOrThrow({ where: { id: challanId }, include: { lines: true } });
    if (ch.status !== 'draft') fail('challan_state', `Challan ${ch.doc_no} is ${ch.status}`);
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: ch.vendor_id } });
    for (const l of ch.lines) {
      if (!l.lot_id) continue;
      const atVendor = await this.ensureVendorWarehouse(tx, ch.plant_id, ch.vendor_id, vendor.code);
      const stores = await this.stores.warehouseOfKind(tx, ch.plant_id, 'stores');
      const moved = await this.stock.transfer(tx, { companyId: ch.company_id, docDate: ch.doc_date, refType: 'jobwork_challan', refId: ch.id, refLineId: l.id, itemId: l.item_id, warehouseId: stores.id, toWarehouseId: atVendor.id, lotId: l.lot_id, qty: num(l.qty_sent), idempotencyKey: `jw:${l.id}:out` });
      await tx.jobwork_challan_line.update({ where: { id: l.id }, data: { value_paise: moved.valuePaise } });
    }
    if (ch.job_card_id) await tx.job_card.update({ where: { id: ch.job_card_id }, data: { status: 'at_vendor', actual_start: this.clock.now() } });
    await tx.jobwork_challan.update({ where: { id: ch.id }, data: { status: 'sent' } });
    const limits = (await this.settings.find<{ inputs_years: number; capital_goods_years: number }>(ch.company_id, 'gst.jobwork_return_limit_years', ch.doc_date, tx)) ?? { inputs_years: 1, capital_goods_years: 3 };
    const deadline = statutoryReturnDeadline(istDate(ch.doc_date), ch.goods_kind as any, { inputsYears: limits.inputs_years, capitalGoodsYears: limits.capital_goods_years });
    await this.bus.emit(tx, {
      type: 'jobwork_challan.sent', companyId: ch.company_id, plantId: ch.plant_id, entityType: 'jobwork_challan', entityId: ch.id,
      payload: { doc_no: ch.doc_no, vendor_name: vendor.name, vendor_whatsapp: vendor.whatsapp, expected_return: istDate(ch.expected_return), statutory_deadline: deadline, qty: ch.lines.reduce((s, l) => s + num(l.qty_sent), 0) },
    });
    return tx.jobwork_challan.findUniqueOrThrow({ where: { id: ch.id }, include: { lines: true } });
  }

  private async ensureVendorWarehouse(tx: Tx, plantId: string, vendorId: string, vendorCode: string) {
    const w = await tx.warehouse.findFirst({ where: { plant_id: plantId, kind: 'at_vendor', party_id: vendorId } });
    if (w) return w;
    const plant = await tx.plant.findUniqueOrThrow({ where: { id: plantId } });
    return tx.warehouse.create({ data: { company_id: plant.company_id, plant_id: plantId, code: `AT-${vendorCode}`, name: `At vendor ${vendorCode}`, kind: 'at_vendor', party_id: vendorId } });
  }

  /** Receipt with processed qty, process loss and scrap returned; partial receipts allowed. */
  async receive(tx: Tx, companyId: string, r: { challan_line_id: string; doc_date: string; qty_received: number; process_loss?: number; scrap_returned?: number }) {
    const line = await tx.jobwork_challan_line.findUniqueOrThrow({ where: { id: r.challan_line_id }, include: { challan: true } });
    const ch = line.challan;
    if (!['sent', 'partially_received'].includes(ch.status)) fail('challan_state', `Challan ${ch.doc_no} is ${ch.status}`);
    const after = { sentQty: num(line.qty_sent), receivedProcessedQty: num(line.qty_received) + r.qty_received, processLossQty: num(line.process_loss) + (r.process_loss ?? 0), scrapReturnedQty: num(line.scrap_returned) + (r.scrap_returned ?? 0) };
    if (challanBalance(after).unexplainedQty < -1e-6) fail('over_received', 'More received than was sent on this challan', 'qty_received');
    const docNo = await this.series.next(tx, companyId, 'jobwork_receipt', ch.plant_id, d(r.doc_date));
    await tx.jobwork_receipt.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(r.doc_date), challan_id: ch.id, challan_line_id: line.id, qty_received: dec(r.qty_received), process_loss: dec(r.process_loss ?? 0), scrap_returned: dec(r.scrap_returned ?? 0) } });
    await tx.jobwork_challan_line.update({ where: { id: line.id }, data: { qty_received: dec(after.receivedProcessedQty), process_loss: dec(after.processLossQty), scrap_returned: dec(after.scrapReturnedQty) } });
    if (line.lot_id) {
      const atVendor = await tx.warehouse.findFirstOrThrow({ where: { plant_id: ch.plant_id, kind: 'at_vendor', party_id: ch.vendor_id } });
      const stores = await this.stores.warehouseOfKind(tx, ch.plant_id, 'stores');
      const back = r.qty_received + (r.scrap_returned ?? 0);
      if (back > 0) await this.stock.transfer(tx, { companyId, docDate: d(r.doc_date), refType: 'jobwork_receipt', refId: ch.id, refLineId: docNo, itemId: line.item_id, warehouseId: atVendor.id, toWarehouseId: stores.id, lotId: line.lot_id, qty: back, idempotencyKey: `jwr:${docNo}` });
      if ((r.process_loss ?? 0) > 0) {
        const sle = await this.stock.issue(tx, { companyId, docDate: d(r.doc_date), refType: 'jobwork_receipt', refId: ch.id, itemId: line.item_id, warehouseId: atVendor.id, lotId: line.lot_id, qty: r.process_loss!, idempotencyKey: `jwl:${docNo}` });
        await this.posting.postKeyed(tx, { companyId, plantId: ch.plant_id, docDate: d(r.doc_date), sourceType: 'jobwork_receipt', sourceId: docNo, eventName: 'jobwork_process_loss', lines: [{ key: 'scrap_loss', debitPaise: sle.value_out_paise }, { key: 'inventory_raw', creditPaise: sle.value_out_paise }] });
      }
    }
    const full = challanBalance(after).unexplainedQty <= 1e-6;
    await tx.jobwork_challan.update({ where: { id: ch.id }, data: { status: full ? 'received' : 'partially_received' } });
    // WIP line: the outside op is complete for what came back; the next op becomes ready.
    if (ch.job_card_id && full) {
      const jc = await tx.job_card.update({ where: { id: ch.job_card_id }, data: { good_qty: dec(after.receivedProcessedQty), reject_qty: dec(after.processLossQty + after.scrapReturnedQty) } });
      await this.production.completeOperation(tx, jc.id, this.clock.now());
    }
    await this.bus.emit(tx, { type: full ? 'jobwork_challan.received' : 'jobwork_challan.partially_received', companyId, plantId: ch.plant_id, entityType: 'jobwork_challan', entityId: ch.id, payload: { doc_no: ch.doc_no, receipt_no: docNo, qty: r.qty_received } });
    return { receipt_no: docNo, unexplained: challanBalance(after).unexplainedQty };
  }

  /** A challan cannot be closed with unexplained quantity (SPEC §8.8 accept). */
  async close(tx: Tx, challanId: string) {
    const ch = await tx.jobwork_challan.findUniqueOrThrow({ where: { id: challanId }, include: { lines: true } });
    for (const l of ch.lines) {
      const ok = canCloseChallan({ sentQty: num(l.qty_sent), receivedProcessedQty: num(l.qty_received), processLossQty: num(l.process_loss), scrapReturnedQty: num(l.scrap_returned) });
      if (!ok.allowed) fail('unexplained_qty', `Challan ${ch.doc_no}: ${ok.reason}`);
    }
    const r = await tx.jobwork_challan.update({ where: { id: ch.id }, data: { status: 'closed' } });
    await this.bus.emit(tx, { type: 'jobwork_challan.closed', companyId: ch.company_id, plantId: ch.plant_id, entityType: 'jobwork_challan', entityId: ch.id, payload: { doc_no: ch.doc_no } });
    return r;
  }

  /** Job-work bill: Dr WIP (job work) + GST input / Cr vendor payable; adds to job cost. */
  async bill(tx: Tx, companyId: string, b: { challan_id: string; vendor_invoice_no: string; doc_date: string; qty: number; rate_per_unit_paise?: bigint }) {
    const ch = await tx.jobwork_challan.findUniqueOrThrow({ where: { id: b.challan_id }, include: { lines: true } });
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: ch.vendor_id } });
    const plant = await tx.plant.findUniqueOrThrow({ where: { id: ch.plant_id } });
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: plant.gst_registration_id } });
    const received = ch.lines.reduce((s, l) => s + num(l.qty_received), 0);
    if (b.qty > received + 1e-6) fail('bill_qty', `Only ${received} received on ${ch.doc_no}; cannot bill ${b.qty}`);
    const rate = b.rate_per_unit_paise ?? ch.rate_per_unit_paise;
    if (rate !== ch.rate_per_unit_paise) fail('rate_mismatch', `Billed rate differs from the job-work order rate`);
    const taxable = mulQtyRate(b.qty, rate);
    const gstPct = (await this.settings.find<number>(companyId, 'gst.jobwork_rate_percent', d(b.doc_date), tx)) ?? 12;
    const gst = splitGst({ taxablePaise: taxable, ratePercent: gstPct, supplierStateCode: vendor.state_code, placeOfSupplyStateCode: reg.state_code });
    const docNo = await this.series.next(tx, companyId, 'vendor_bill', ch.plant_id, d(b.doc_date));
    const bill = await tx.vendor_bill.create({ data: { company_id: companyId, plant_id: ch.plant_id, doc_no: docNo, doc_date: d(b.doc_date), vendor_id: vendor.id, vendor_invoice_no: b.vendor_invoice_no, vendor_invoice_date: d(b.doc_date), acceptance_date: d(b.doc_date), taxable_paise: taxable, cgst_paise: gst.cgst, sgst_paise: gst.sgst, igst_paise: gst.igst, total_paise: taxable + gst.total, due_date: d(addDays(b.doc_date, vendor.agreed_credit_days)), match_status: 'matched', kind: 'jobwork', created_by: actorId() } });
    await this.posting.post(tx, { companyId, plantId: ch.plant_id, docDate: d(b.doc_date), partyType: 'vendor', event: { type: 'jobwork_bill', sourceType: 'jobwork_bill', sourceId: bill.id, vendorId: vendor.id, valuePaise: taxable, gst: { cgst: gst.cgst, sgst: gst.sgst, igst: gst.igst } } });
    if (ch.job_card_id) {
      const jc = await tx.job_card.findUniqueOrThrow({ where: { id: ch.job_card_id }, include: { work_order: true } });
      await tx.work_order.update({ where: { id: jc.work_order_id }, data: { actual_cost: addCost(jc.work_order.actual_cost, 'jobwork', taxable) } });
    }
    await this.bus.emit(tx, { type: 'vendor_bill.booked', companyId, plantId: ch.plant_id, entityType: 'vendor_bill', entityId: bill.id, payload: { doc_no: docNo, vendor_name: vendor.name, kind: 'jobwork', total_paise: bill.total_paise.toString() } });
    return bill;
  }

  /** Material-at-vendor ledger by vendor, item and lot, with value (SPEC §8.8). */
  async atVendor(companyId: string) {
    const lines = await this.prisma.jobwork_challan_line.findMany({ where: { challan: { company_id: companyId, status: { in: ['sent', 'partially_received'] } } }, include: { challan: true } });
    const vendors = await this.prisma.vendor.findMany({ where: { id: { in: lines.map((l) => l.challan.vendor_id) } } });
    const today = istDate(this.clock.now());
    return lines.map((l) => {
      const bal = challanBalance({ sentQty: num(l.qty_sent), receivedProcessedQty: num(l.qty_received), processLossQty: num(l.process_loss), scrapReturnedQty: num(l.scrap_returned) }).unexplainedQty;
      const days = Math.round((d(today).getTime() - l.challan.doc_date.getTime()) / 86400000);
      return { challan: l.challan.doc_no, vendor: vendors.find((v) => v.id === l.challan.vendor_id)?.name, process: l.challan.process, item_id: l.item_id, lot_id: l.lot_id, qty_at_vendor: bal, value_paise: num(l.qty_sent) ? (l.value_paise * BigInt(Math.round(bal * 10000))) / BigInt(Math.round(num(l.qty_sent) * 10000)) : 0n, kind: l.lot_id ? 'stock' : 'wip', days_out: days, expected_return: l.challan.expected_return };
    });
  }

  /** ITC-04 style data from the ledger (prepare only; no filing). */
  async itc04(companyId: string, from: Date, to: Date) {
    const chs = await this.prisma.jobwork_challan.findMany({ where: { company_id: companyId, doc_date: { gte: from, lte: to } }, include: { lines: true } });
    const receipts = await this.prisma.jobwork_receipt.findMany({ where: { company_id: companyId, doc_date: { gte: from, lte: to } } });
    return { sent: chs.flatMap((c) => c.lines.map((l) => ({ challan: c.doc_no, date: c.doc_date, item_id: l.item_id, qty: num(l.qty_sent), value_paise: l.value_paise, goods_kind: c.goods_kind }))), received: receipts };
  }
}
