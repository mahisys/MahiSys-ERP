import { Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, istDate } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { PostingService } from '../accounts/posting.service';

const bucket = (days: number) => (days <= 0 ? 'not_due' : days <= 30 ? '1_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : 'over_90');

/** Finance operations (SPEC §8.12): receipts and allocation, ageing, job cost. */
@Injectable()
export class FinanceService {
  constructor(private readonly prisma: PrismaService, private readonly bus: EventBus, private readonly series: NumberSeriesService, private readonly posting: PostingService, private readonly clock: Clock) {}

  /**
   * Customer receipt allocated to invoices.
   * ASSUMPTION: v1 requires full allocation (no on-account receipts) so the receivable
   * control account always equals open documents.
   */
  async receive(tx: Tx, companyId: string, p: { customer_id: string; bank_ledger_id: string; doc_date: string; reference?: string; tds_paise?: bigint; allocations: Array<{ invoice_id: string; amount_paise: bigint }> }) {
    const gross = p.allocations.reduce((s, a) => s + a.amount_paise, 0n);
    const tds = p.tds_paise ?? 0n;
    if (gross <= 0n) fail('amount', 'Receipt amount must be positive');
    if (tds > gross) fail('tds', 'TDS cannot exceed the amount');
    for (const a of p.allocations) {
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: a.invoice_id } });
      if (inv.customer_id !== p.customer_id) fail('wrong_customer', `Invoice ${inv.doc_no} belongs to another customer`);
      if (inv.status !== 'saved') fail('invoice_state', `Invoice ${inv.doc_no} is ${inv.status}`);
      if (a.amount_paise > inv.total_paise - inv.received_paise) fail('over_allocation', `Only ${inv.total_paise - inv.received_paise} paise open on ${inv.doc_no}`);
      await tx.invoice.update({ where: { id: inv.id }, data: { received_paise: inv.received_paise + a.amount_paise } });
    }
    const docNo = await this.series.next(tx, companyId, 'receipt', null, d(p.doc_date));
    const pay = await tx.payment.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(p.doc_date), direction: 'in', party_type: 'customer', party_id: p.customer_id, bank_ledger_id: p.bank_ledger_id, amount_paise: gross - tds, tds_paise: tds, reference: p.reference, allocations: p.allocations.map((a) => ({ doc_type: 'invoice', doc_id: a.invoice_id, amount_paise: a.amount_paise.toString() })), created_by: actorId() } });
    await this.posting.post(tx, { companyId, docDate: d(p.doc_date), partyType: 'customer', event: { type: 'customer_receipt', sourceType: 'receipt', sourceId: pay.id, customerId: p.customer_id, amountPaise: gross, tdsDeductedPaise: tds } });
    for (const a of p.allocations) {
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: a.invoice_id } });
      await this.bus.emit(tx, { type: inv.received_paise >= inv.total_paise ? 'invoice.paid' : 'invoice.part_paid', companyId, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, receipt_no: docNo } });
    }
    return pay;
  }

  async receivablesAgeing(companyId: string) {
    const today = istDate(this.clock.now());
    const inv = await this.prisma.invoice.findMany({ where: { company_id: companyId, status: 'saved' } });
    const custs = await this.prisma.customer.findMany({ where: { company_id: companyId } });
    return inv.filter((i) => i.total_paise > i.received_paise).map((i) => {
      const days = Math.round((d(today).getTime() - i.due_date.getTime()) / 86400000);
      return { invoice_id: i.id, doc_no: i.doc_no, customer: custs.find((c) => c.id === i.customer_id)?.name, due_date: i.due_date, days_overdue: Math.max(0, days), bucket: bucket(days), open_paise: i.total_paise - i.received_paise };
    });
  }

  async payablesAgeing(companyId: string) {
    const today = istDate(this.clock.now());
    const bills = await this.prisma.vendor_bill.findMany({ where: { company_id: companyId, kind: { not: 'debit_note' }, status: { in: ['booked', 'partially_paid', 'on_hold'] } } });
    const vendors = await this.prisma.vendor.findMany({ where: { company_id: companyId } });
    return bills.map((b) => {
      const v = vendors.find((x) => x.id === b.vendor_id);
      const days = Math.round((d(today).getTime() - b.due_date.getTime()) / 86400000);
      return { bill_id: b.id, doc_no: b.doc_no, vendor: v?.name, msme: v?.msme_category, due_date: b.due_date, days_overdue: Math.max(0, days), days_to_due: -days, bucket: bucket(days), open_paise: b.total_paise - b.tds_paise - b.paid_paise, status: b.status };
    });
  }

  /** Daily job: MSME payment alerts and customer payment reminders become events → tasks. */
  async dailyDues(tx: Tx, companyId: string) {
    const today = istDate(this.clock.now());
    const bills = await tx.vendor_bill.findMany({ where: { company_id: companyId, kind: { not: 'debit_note' }, status: { in: ['booked', 'partially_paid'] } } });
    let n = 0;
    for (const b of bills) {
      const v = await tx.vendor.findUniqueOrThrow({ where: { id: b.vendor_id } });
      if (!v.msme_category) continue;
      const left = Math.round((b.due_date.getTime() - d(today).getTime()) / 86400000);
      if ([10, 3].includes(left)) {
        await this.bus.emit(tx, { type: 'msme_payment.nearing_limit', companyId, plantId: b.plant_id, entityType: 'vendor_bill', entityId: b.id, payload: { doc_no: b.doc_no, vendor_name: v.name, days_left: left, open_paise: (b.total_paise - b.tds_paise - b.paid_paise).toString() } });
        n++;
      }
    }
    const inv = await tx.invoice.findMany({ where: { company_id: companyId, status: 'saved' } });
    for (const i of inv) {
      if (i.received_paise >= i.total_paise) continue;
      const left = Math.round((i.due_date.getTime() - d(today).getTime()) / 86400000);
      if (left === 7 || left === 0 || (left < 0 && -left % 7 === 0)) {
        const c = await tx.customer.findUniqueOrThrow({ where: { id: i.customer_id } });
        await this.bus.emit(tx, { type: 'payment.due', companyId, plantId: i.plant_id, entityType: 'invoice', entityId: i.id, payload: { doc_no: i.doc_no, customer_name: c.name, customer_whatsapp: c.whatsapp, days_overdue: Math.max(0, -left), open_paise: (i.total_paise - i.received_paise).toString(), impact_paise: (i.total_paise - i.received_paise).toString() } });
        n++;
      }
    }
    return n;
  }

  async jobCost(woId: string) {
    const wo = await this.prisma.work_order.findUniqueOrThrow({ where: { id: woId } });
    const c = wo.actual_cost as any;
    const actual = ['material', 'machine', 'labour', 'jobwork'].reduce((s, k) => s + BigInt(c?.[k] ?? 0), 0n);
    const std = (wo.standard_breakdown ?? {}) as Record<string, string>;
    const elements = ['material', 'machine', 'labour', 'jobwork', 'overhead'].map((k) => {
      const s = BigInt(std[k] ?? 0);
      const a = BigInt(c?.[k] ?? 0);
      return { element: k, standard_paise: s.toString(), actual_paise: a.toString(), variance_paise: (a - s).toString() };
    });
    return { doc_no: wo.doc_no, status: wo.status, qty: wo.qty, good_qty: wo.good_qty, standard_paise: wo.standard_cost_paise, actual_paise: actual, breakdown: c, standard_breakdown: std, elements, variance_paise: actual - wo.standard_cost_paise };
  }
}
