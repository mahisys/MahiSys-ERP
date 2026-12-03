import { Injectable, OnModuleInit } from '@nestjs/common';
import { computeTds, mulQtyRate, msmeDueDate, splitGst, threeWayMatch, computeVendorRating, fiscalYearOf } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec, istDate, num } from '../../common/util';
import { EventBus } from '../platform/events.service';
import { AuditService } from '../platform/audit.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { ApprovalService } from '../platform/approval.service';
import { SettingsService } from '../platform/settings.service';
import { PostingService } from '../accounts/posting.service';
import { Clock } from '../../common/clock';

export interface IndentInput {
  plant_id: string;
  doc_date: string;
  origin?: 'manual' | 'mrp' | 'reorder';
  required_by?: string;
  source_type?: string;
  source_id?: string;
  lines: Array<{ item_id: string; qty: number; uom?: string }>;
}

/**
 * Purchase (SPEC §8.5) and the payables side of finance operations (SPEC §8.12):
 * indent → approval by matrix → rate-contract auto-PO or manual PO → send/acknowledge →
 * vendor bill with three-way match, MSME clock and TDS → payment.
 */
@Injectable()
export class PurchaseService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly audit: AuditService,
    private readonly series: NumberSeriesService,
    private readonly approvals: ApprovalService,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    // Approval outcome moves the indent / PO forward (rule 2: reactions via events).
    this.bus.subscribe('purchase.approvals', 'approval.decided', async (e, tx) => {
      const p = e.payload as any;
      if (p.final === 'pending') return;
      if (e.entity_type === 'indent') {
        if (p.final === 'approved') await this.onIndentApproved(tx, e.entity_id);
        else await tx.indent.update({ where: { id: e.entity_id }, data: { status: 'rejected' } });
      }
      if (e.entity_type === 'purchase_order') {
        await tx.purchase_order.update({ where: { id: e.entity_id }, data: { status: p.final === 'approved' ? 'approved' : 'cancelled' } });
        if (p.final === 'approved') await this.send(tx, e.entity_id);
      }
    });
  }

  private async rate(tx: Tx, companyId: string, itemId: string, on: Date) {
    const rc = await tx.price_list.findFirst({
      where: { company_id: companyId, party_type: 'vendor', item_id: itemId, is_rate_contract: true, valid_from: { lte: on }, OR: [{ valid_to: null }, { valid_to: { gte: on } }] },
      orderBy: { valid_from: 'desc' },
    });
    return rc;
  }

  async createIndent(tx: Tx, companyId: string, i: IndentInput) {
    const docDate = d(i.doc_date);
    const docNo = await this.series.next(tx, companyId, 'indent', i.plant_id, docDate);
    const items = await tx.item.findMany({ where: { id: { in: i.lines.map((l) => l.item_id) } } });
    const lines = await Promise.all(
      i.lines.map(async (l) => {
        const it = items.find((x) => x.id === l.item_id)!;
        const rc = await this.rate(tx, companyId, l.item_id, docDate);
        const est = rc?.rate_paise ?? it.last_purchase_rate_paise;
        return { item_id: l.item_id, qty: dec(l.qty), uom: l.uom ?? it.uom, est_rate_paise: est, _value: mulQtyRate(l.qty, est) };
      }),
    );
    const value = lines.reduce((s, l) => s + l._value, 0n);
    const indent = await tx.indent.create({
      data: {
        company_id: companyId, plant_id: i.plant_id, doc_no: docNo, doc_date: docDate, origin: i.origin ?? 'manual', status: 'pending_approval',
        required_by: i.required_by ? d(i.required_by) : null, value_paise: value, source_type: i.source_type, source_id: i.source_id, created_by: actorId(),
        lines: { create: lines.map(({ _value, ...l }) => l) },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, 'indent', indent.id, 'create', undefined, indent);
    await this.bus.emit(tx, { type: 'indent.raised', companyId, plantId: i.plant_id, entityType: 'indent', entityId: indent.id, payload: { doc_no: docNo, origin: indent.origin, value_paise: value.toString() } });
    const req = await this.approvals.request(tx, { companyId, plantId: i.plant_id, entityType: 'indent', entityId: indent.id, docNo, valuePaise: value });
    if (!req) await this.onIndentApproved(tx, indent.id);
    return tx.indent.findUniqueOrThrow({ where: { id: indent.id }, include: { lines: true } });
  }

  /** Approved indent: rate-contract lines become a PO with no human step (SPEC §8.5 accept). */
  async onIndentApproved(tx: Tx, indentId: string) {
    const indent = await tx.indent.update({ where: { id: indentId }, data: { status: 'approved' }, include: { lines: true } });
    await this.bus.emit(tx, { type: 'indent.approved', companyId: indent.company_id, plantId: indent.plant_id, entityType: 'indent', entityId: indent.id, payload: { doc_no: indent.doc_no } });
    const byVendor = new Map<string, Array<{ line: (typeof indent.lines)[number]; rate: bigint }>>();
    for (const l of indent.lines) {
      const rc = await this.rate(tx, indent.company_id, l.item_id, indent.doc_date);
      if (!rc) continue;
      byVendor.set(rc.party_id, [...(byVendor.get(rc.party_id) ?? []), { line: l, rate: rc.rate_paise }]);
    }
    for (const [vendorId, ls] of byVendor) {
      const po = await this.createPo(tx, indent.company_id, {
        plant_id: indent.plant_id, vendor_id: vendorId, doc_date: istDate(this.clock.now()), source_type: 'indent', source_id: indent.id, auto: true,
        lines: ls.map(({ line, rate }) => ({ item_id: line.item_id, qty: num(line.qty), rate_paise: rate, due_date: istDate(indent.required_by ?? new Date(this.clock.now().getTime() + 7 * 86400000)), indent_line_id: line.id })),
      });
      for (const { line } of ls) await tx.indent_line.update({ where: { id: line.id }, data: { ordered_qty: line.qty } });
      await this.send(tx, po.id);
    }
    const remaining = await tx.indent_line.count({ where: { indent_id: indentId, ordered_qty: { equals: 0 } } });
    if (!remaining) await tx.indent.update({ where: { id: indentId }, data: { status: 'ordered' } });
  }

  async createPo(tx: Tx, companyId: string, p: { plant_id: string; vendor_id: string; doc_date: string; payment_terms?: string; source_type?: string; source_id?: string; auto?: boolean; lines: Array<{ item_id: string; qty: number; rate_paise: bigint; due_date: string; indent_line_id?: string; gst_percent?: number }> }) {
    const docDate = d(p.doc_date);
    const docNo = await this.series.next(tx, companyId, 'purchase_order', p.plant_id, docDate);
    const items = await tx.item.findMany({ where: { id: { in: p.lines.map((l) => l.item_id) } } });
    const total = p.lines.reduce((s, l) => s + mulQtyRate(l.qty, l.rate_paise), 0n);
    const po = await tx.purchase_order.create({
      data: {
        company_id: companyId, plant_id: p.plant_id, doc_no: docNo, doc_date: docDate, vendor_id: p.vendor_id, payment_terms: p.payment_terms,
        total_paise: total, status: p.auto ? 'approved' : 'pending_approval', source_type: p.source_type, source_id: p.source_id, created_by: actorId(),
        lines: {
          create: p.lines.map((l) => {
            const it = items.find((x) => x.id === l.item_id)!;
            return { item_id: l.item_id, qty: dec(l.qty), uom: it.uom, rate_paise: l.rate_paise, gst_percent: dec(l.gst_percent ?? num(it.gst_percent)), due_date: d(l.due_date), indent_line_id: l.indent_line_id };
          }),
        },
      },
      include: { lines: true },
    });
    // Indent lines ordered through this PO: track ordered qty; a fully ordered indent leaves the to-do list.
    const indentIds = new Set<string>();
    for (const l of p.lines.filter((x) => x.indent_line_id)) {
      const il = await tx.indent_line.findUniqueOrThrow({ where: { id: l.indent_line_id! } });
      await tx.indent_line.update({ where: { id: il.id }, data: { ordered_qty: dec(num(il.ordered_qty) + l.qty) } });
      indentIds.add(il.indent_id);
    }
    for (const indentId of indentIds) {
      const ls = await tx.indent_line.findMany({ where: { indent_id: indentId } });
      if (ls.every((x) => num(x.ordered_qty) >= num(x.qty) - 1e-9)) await tx.indent.update({ where: { id: indentId }, data: { status: 'ordered' } });
    }
    await this.audit.record(tx, 'purchase_order', po.id, 'create', undefined, po);
    await this.bus.emit(tx, { type: 'purchase_order.created', companyId, plantId: p.plant_id, entityType: 'purchase_order', entityId: po.id, payload: { doc_no: docNo, total_paise: total.toString(), auto: !!p.auto } });
    if (!p.auto) {
      const req = await this.approvals.request(tx, { companyId, plantId: p.plant_id, entityType: 'purchase_order', entityId: po.id, docNo, valuePaise: total });
      if (!req) {
        await tx.purchase_order.update({ where: { id: po.id }, data: { status: 'approved' } });
      }
    }
    return tx.purchase_order.findUniqueOrThrow({ where: { id: po.id }, include: { lines: true } });
  }

  /** Send to vendor: acknowledgement request + delivery reminders are rule-driven tasks. */
  async send(tx: Tx, poId: string) {
    const po = await tx.purchase_order.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
    if (po.status !== 'approved') fail('po_state', `PO ${po.doc_no} must be approved before sending`);
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: po.vendor_id } });
    await tx.purchase_order.update({ where: { id: poId }, data: { status: 'sent' } });
    const due = po.lines.map((l) => l.due_date).sort((a, b) => +a - +b)[0];
    await this.bus.emit(tx, {
      type: 'purchase_order.sent', companyId: po.company_id, plantId: po.plant_id, entityType: 'purchase_order', entityId: po.id,
      payload: { doc_no: po.doc_no, vendor_name: vendor.name, vendor_whatsapp: vendor.whatsapp, due_date: due?.toISOString().slice(0, 10), total_paise: po.total_paise.toString() },
    });
  }

  async acknowledge(tx: Tx, poId: string, committedDate?: string) {
    const po = await tx.purchase_order.update({ where: { id: poId }, data: { status: 'acknowledged', acknowledged_at: this.clock.now(), committed_date: committedDate ? d(committedDate) : undefined } });
    await this.bus.emit(tx, { type: 'purchase_order.acknowledged', companyId: po.company_id, plantId: po.plant_id, entityType: 'purchase_order', entityId: po.id, payload: { doc_no: po.doc_no, committed_date: committedDate } });
    return po;
  }

  /** Vendor rating from delivery and quality data (SPEC §8.5). */
  async refreshVendorRating(tx: Tx, vendorId: string) {
    const grns = await tx.grn.findMany({ where: { vendor_id: vendorId, status: { not: 'draft' } }, include: { lines: true } });
    const poLineIds = grns.flatMap((g) => g.lines.map((l) => l.po_line_id).filter(Boolean)) as string[];
    const poLines = await tx.po_line.findMany({ where: { id: { in: poLineIds } } });
    const deliveries = grns.flatMap((g) => g.lines.filter((l) => l.po_line_id).map((l) => ({ promised: poLines.find((p) => p.id === l.po_line_id)!.due_date.toISOString().slice(0, 10), received: g.doc_date.toISOString().slice(0, 10) })));
    const receivedQty = grns.reduce((s, g) => s + g.lines.reduce((a, l) => a + num(l.received_qty), 0), 0);
    const rejectedQty = grns.reduce((s, g) => s + g.lines.reduce((a, l) => a + num(l.rejected_qty), 0), 0);
    const r = computeVendorRating({ deliveries, receivedQty, rejectedQty, weights: { delivery: 0.5, quality: 0.5 } });
    await tx.vendor.update({ where: { id: vendorId }, data: { rating_score: dec(r.score), on_time_percent: dec(r.onTimePercent), quality_ppm: Math.round(r.ppm) } });
    return r;
  }

  /**
   * Book a vendor bill with three-way match (PO, GRN accepted qty, bill) and tolerances.
   * Posts vendor_bill_booked (+ tds_on_vendor). MSME due date from settings (SPEC §8.12).
   */
  async bookBill(tx: Tx, companyId: string, b: { plant_id: string; vendor_id: string; vendor_invoice_no: string; vendor_invoice_date: string; acceptance_date?: string; doc_date: string; lines: Array<{ grn_line_id: string; qty: number; rate_paise: bigint }> }) {
    const docDate = d(b.doc_date);
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: b.vendor_id } });
    const plant = await tx.plant.findUniqueOrThrow({ where: { id: b.plant_id } });
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: plant.gst_registration_id } });
    const grnLines = await tx.grn_line.findMany({ where: { id: { in: b.lines.map((l) => l.grn_line_id) } }, include: { grn: true } });
    if (grnLines.length !== b.lines.length) fail('grn_missing', 'Every bill line must refer to a GRN line');
    if (grnLines.some((g) => g.grn.vendor_id !== b.vendor_id)) fail('grn_vendor', 'GRN belongs to another vendor');
    const poLines = await tx.po_line.findMany({ where: { id: { in: grnLines.map((g) => g.po_line_id!).filter(Boolean) } } });
    const tol = (await this.settings.find<{ qty: number; rate: number }>(companyId, 'purchase.three_way_tolerance_percent', docDate, tx)) ?? { qty: 0, rate: 0 };
    const match = threeWayMatch(
      grnLines.map((g) => { const p = poLines.find((x) => x.id === g.po_line_id); return { lineKey: g.id, qty: p ? num(p.qty) : num(g.received_qty), ratePaise: p?.rate_paise ?? g.rate_paise }; }),
      grnLines.map((g) => ({ lineKey: g.id, acceptedQty: num(g.accepted_qty) })),
      b.lines.map((l) => ({ lineKey: l.grn_line_id, qty: l.qty, ratePaise: l.rate_paise })),
      { qtyTolerancePercent: tol.qty, rateTolerancePercent: tol.rate },
    );
    // GRNI is cleared at GRN value; any rate difference goes to purchase price variance.
    let grni = 0n;
    let taxable = 0n;
    let cgst = 0n, sgst = 0n, igst = 0n;
    for (const l of b.lines) {
      const g = grnLines.find((x) => x.id === l.grn_line_id)!;
      const p = poLines.find((x) => x.id === g.po_line_id);
      grni += mulQtyRate(l.qty, g.rate_paise);
      const lt = mulQtyRate(l.qty, l.rate_paise);
      taxable += lt;
      const gst = splitGst({ taxablePaise: lt, ratePercent: num(p?.gst_percent ?? 18), supplierStateCode: vendor.state_code, placeOfSupplyStateCode: reg.state_code });
      cgst += gst.cgst; sgst += gst.sgst; igst += gst.igst;
    }
    const total = taxable + cgst + sgst + igst;
    // TDS (settings per section; needs CA verification before go-live)
    let tds = 0n;
    if (vendor.tds_section) {
      const sec = await this.settings.find<{ rate_percent: number; threshold_single_paise?: string; threshold_aggregate_paise?: string; no_pan_rate_percent: number }>(companyId, `tds.section.${vendor.tds_section}`, docDate, tx);
      if (sec) {
        const fy = fiscalYearOf(docDate);
        const agg = await tx.vendor_bill.aggregate({ where: { vendor_id: vendor.id, doc_date: { gte: fy.start, lte: docDate } }, _sum: { taxable_paise: true } });
        tds = computeTds({ amountPaise: taxable, sectionRatePercent: sec.rate_percent, thresholdSinglePaise: sec.threshold_single_paise ? BigInt(sec.threshold_single_paise) : undefined, thresholdAggregatePaise: sec.threshold_aggregate_paise ? BigInt(sec.threshold_aggregate_paise) : undefined, aggregateSoFarPaise: agg._sum.taxable_paise ?? 0n, panAvailable: !!vendor.pan, noPanRatePercent: sec.no_pan_rate_percent }).tdsPaise;
      }
    }
    // Due date: MSME vendors capped by the statutory limit (settings).
    const acceptance = b.acceptance_date ?? b.doc_date;
    let due = new Date(d(acceptance).getTime() + vendor.agreed_credit_days * 86400000).toISOString().slice(0, 10);
    if (vendor.msme_category === 'micro' || vendor.msme_category === 'small') {
      const lim = (await this.settings.find<{ without_agreement_days: number; with_agreement_days: number }>(companyId, 'msme.payment_limit_days', docDate, tx)) ?? { without_agreement_days: 15, with_agreement_days: 45 };
      due = msmeDueDate({ acceptanceDate: acceptance, agreedDays: vendor.agreed_credit_days, hasWrittenAgreement: vendor.has_written_payment_agreement, limitWithoutAgreementDays: lim.without_agreement_days, limitWithAgreementDays: lim.with_agreement_days }).dueDate;
    }
    const docNo = await this.series.next(tx, companyId, 'vendor_bill', b.plant_id, docDate);
    const bill = await tx.vendor_bill.create({
      data: {
        company_id: companyId, plant_id: b.plant_id, doc_no: docNo, doc_date: docDate, vendor_id: vendor.id, vendor_invoice_no: b.vendor_invoice_no,
        vendor_invoice_date: d(b.vendor_invoice_date), acceptance_date: d(acceptance), po_id: poLines[0]?.po_id ?? null, taxable_paise: taxable,
        cgst_paise: cgst, sgst_paise: sgst, igst_paise: igst, tds_paise: tds, total_paise: total, due_date: d(due),
        match_status: match.overall === 'matched' ? 'matched' : 'mismatch', match_result: JSON.parse(JSON.stringify(match, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))),
        status: match.overall === 'matched' ? 'booked' : 'on_hold', created_by: actorId(),
        lines: { create: b.lines.map((l) => { const g = grnLines.find((x) => x.id === l.grn_line_id)!; const p = poLines.find((x) => x.id === g.po_line_id); return { grn_line_id: g.id, po_line_id: g.po_line_id, item_id: g.item_id, qty: dec(l.qty), rate_paise: l.rate_paise, gst_percent: p?.gst_percent ?? dec(18) }; }) },
      },
      include: { lines: true },
    });
    // A held (mismatched) bill does not post until a person releases it.
    if (match.overall === 'matched') await this.postBill(tx, bill.id, grni);
    await this.audit.record(tx, 'vendor_bill', bill.id, 'create', undefined, bill);
    await this.bus.emit(tx, {
      type: match.overall === 'matched' ? 'vendor_bill.booked' : 'vendor_bill.mismatch', companyId, plantId: b.plant_id, entityType: 'vendor_bill', entityId: bill.id,
      payload: { doc_no: docNo, vendor_name: vendor.name, total_paise: total.toString(), due_date: due, msme: !!vendor.msme_category, issues: match.lines.filter((l) => l.status !== 'matched').map((l) => l.status) },
    });
    return bill;
  }

  /** Posts a booked bill: Dr GRNI + GST input (+ price variance) / Cr vendor; then TDS. */
  async postBill(tx: Tx, billId: string, grniPaise?: bigint) {
    const bill = await tx.vendor_bill.findUniqueOrThrow({ where: { id: billId }, include: { lines: true } });
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: bill.vendor_id } });
    let grni = grniPaise;
    if (grni === undefined) {
      const gls = await tx.grn_line.findMany({ where: { id: { in: bill.lines.map((l) => l.grn_line_id!).filter(Boolean) } } });
      grni = bill.lines.reduce((s, l) => s + mulQtyRate(num(l.qty), gls.find((g) => g.id === l.grn_line_id)?.rate_paise ?? l.rate_paise), 0n);
    }
    const rateDiffTo = (await this.settings.find<string>(bill.company_id, 'purchase.rate_difference_to', bill.doc_date, tx)) ?? 'purchase_price_variance';
    await this.posting.post(tx, {
      companyId: bill.company_id, plantId: bill.plant_id, docDate: bill.doc_date, partyType: 'vendor', narration: `Bill ${bill.vendor_invoice_no} from ${vendor.name}`,
      event: { type: 'vendor_bill_booked', sourceType: 'vendor_bill', sourceId: bill.id, vendorId: vendor.id, grniPaise: grni, gst: { cgst: bill.cgst_paise, sgst: bill.sgst_paise, igst: bill.igst_paise }, rateDifferencePaise: bill.taxable_paise - grni, rateDifferenceTo: rateDiffTo as any },
    });
    if (bill.tds_paise > 0n) {
      await this.posting.post(tx, { companyId: bill.company_id, plantId: bill.plant_id, docDate: bill.doc_date, partyType: 'vendor', event: { type: 'tds_on_vendor', sourceType: 'vendor_bill', sourceId: bill.id, vendorId: vendor.id, tdsPaise: bill.tds_paise } });
    }
  }

  /** Release a held bill after the mismatch is resolved (approver decision). */
  async releaseBill(tx: Tx, billId: string, note: string) {
    const bill = await tx.vendor_bill.findUniqueOrThrow({ where: { id: billId } });
    if (bill.status !== 'on_hold') fail('bill_state', `Bill ${bill.doc_no} is not on hold`);
    if (!note?.trim()) fail('note_required', 'Record why the mismatch is accepted', 'note');
    await this.postBill(tx, bill.id);
    const r = await tx.vendor_bill.update({ where: { id: bill.id }, data: { status: 'booked', match_status: 'matched' } });
    await this.audit.record(tx, 'vendor_bill', bill.id, 'release', bill, { ...r, note });
    await this.bus.emit(tx, { type: 'vendor_bill.released', companyId: bill.company_id, plantId: bill.plant_id, entityType: 'vendor_bill', entityId: bill.id, payload: { doc_no: bill.doc_no, note } });
    return r;
  }

  /** Vendor payment with allocation against bills (MSME first in proposals). */
  async pay(tx: Tx, companyId: string, p: { vendor_id: string; bank_ledger_id: string; doc_date: string; reference?: string; allocations: Array<{ bill_id: string; amount_paise: bigint }> }) {
    const docDate = d(p.doc_date);
    const amount = p.allocations.reduce((s, a) => s + a.amount_paise, 0n);
    if (amount <= 0n) fail('amount', 'Payment amount must be positive');
    for (const a of p.allocations) {
      const bill = await tx.vendor_bill.findUniqueOrThrow({ where: { id: a.bill_id } });
      if (bill.vendor_id !== p.vendor_id) fail('bill_vendor', `Bill ${bill.doc_no} belongs to another vendor`);
      if (bill.status === 'on_hold') fail('bill_on_hold', `Bill ${bill.doc_no} is on hold (three-way mismatch)`);
      const open = bill.total_paise - bill.tds_paise - bill.paid_paise;
      if (a.amount_paise > open) fail('over_allocation', `Only ${open} paise open on bill ${bill.doc_no}`);
      const paid = bill.paid_paise + a.amount_paise;
      await tx.vendor_bill.update({ where: { id: bill.id }, data: { paid_paise: paid, status: paid === bill.total_paise - bill.tds_paise ? 'paid' : 'partially_paid' } });
    }
    const docNo = await this.series.next(tx, companyId, 'payment', null, docDate);
    const pay = await tx.payment.create({ data: { company_id: companyId, doc_no: docNo, doc_date: docDate, direction: 'out', party_type: 'vendor', party_id: p.vendor_id, bank_ledger_id: p.bank_ledger_id, amount_paise: amount, reference: p.reference, allocations: p.allocations.map((a) => ({ doc_type: 'vendor_bill', doc_id: a.bill_id, amount_paise: a.amount_paise.toString() })), created_by: actorId() } });
    // Bank account: posting rule 'bank' maps to the default bank; a specific bank ledger overrides via plant-less rule.
    await this.posting.post(tx, { companyId, docDate, partyType: 'vendor', event: { type: 'vendor_payment', sourceType: 'payment', sourceId: pay.id, vendorId: p.vendor_id, amountPaise: amount } });
    for (const a of p.allocations) {
      await this.bus.emit(tx, { type: 'vendor_bill.paid', companyId, entityType: 'vendor_bill', entityId: a.bill_id, payload: { payment_no: docNo, amount_paise: a.amount_paise.toString() } });
    }
    return pay;
  }

  /** Payment proposal by due date, MSME first (SPEC §8.12). */
  async proposal(companyId: string, upTo: Date) {
    const bills = await this.prisma.vendor_bill.findMany({ where: { company_id: companyId, kind: { not: 'debit_note' }, status: { in: ['booked', 'partially_paid'] }, due_date: { lte: upTo } }, orderBy: { due_date: 'asc' } });
    const vendors = await this.prisma.vendor.findMany({ where: { id: { in: bills.map((b) => b.vendor_id) } } });
    return bills
      .map((b) => { const v = vendors.find((x) => x.id === b.vendor_id)!; return { bill_id: b.id, doc_no: b.doc_no, vendor: v.name, msme: v.msme_category, due_date: b.due_date, open_paise: b.total_paise - b.tds_paise - b.paid_paise }; })
      .sort((a, b) => Number(!!b.msme) - Number(!!a.msme) || +a.due_date - +b.due_date);
  }
}
