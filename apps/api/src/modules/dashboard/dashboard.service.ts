import { Injectable, OnModuleInit } from '@nestjs/common';
import { formatINR, mulQtyRate } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { istDate, num } from '../../common/util';

const REFRESH_ON = /^(sales_order|invoice|approval|machine|breakdown|production_entry|grn|vendor_bill|einvoice|work_order|downtime)\./;

/**
 * Owner dashboard read model (SPEC §8.15): figures are recomputed by an event subscriber
 * and stored in dashboard_metric, so the page reads one table instead of running heavy queries.
 */
@Injectable()
export class DashboardService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly bus: EventBus, private readonly clock: Clock) {}

  onModuleInit() {
    this.bus.subscribe('dashboard.read_model', REFRESH_ON, (e, tx) => this.refresh(tx, e.company_id));
  }

  async refresh(tx: Tx, companyId: string) {
    const today = new Date(istDate(this.clock.now()) + 'T00:00:00Z');
    const openSo = await tx.sales_order_line.findMany({ where: { sales_order: { company_id: companyId, status: { in: ['accepted', 'in_production', 'ready', 'partially_dispatched', 'credit_hold'] } } }, include: { sales_order: true } });
    const orderBook = openSo.reduce((s, l) => s + mulQtyRate(num(l.qty) - num(l.dispatched_qty), l.rate_paise), 0n);
    const orders = new Set(openSo.map((l) => l.sales_order_id));
    const atRisk = new Set(openSo.filter((l) => l.sales_order.at_risk || l.delivery_date < today).map((l) => l.sales_order_id));
    const inv = await tx.invoice.findMany({ where: { company_id: companyId, status: 'saved', due_date: { lt: today } } });
    const overdue = inv.filter((i) => i.total_paise > i.received_paise);
    const oldest = overdue.reduce((m, i) => Math.max(m, Math.round((today.getTime() - i.due_date.getTime()) / 86400000)), 0);
    const approvals = await tx.approval_request.findMany({ where: { company_id: companyId, status: 'pending' } });
    const machines = await tx.machine.groupBy({ by: ['status'], where: { company_id: companyId }, _count: true });
    const metrics: Record<string, unknown> = {
      order_book: { paise: orderBook.toString(), open_orders: orders.size, at_risk: atRisk.size },
      receivables_overdue: { paise: overdue.reduce((s, i) => s + i.total_paise - i.received_paise, 0n).toString(), invoices: overdue.length, oldest_days: oldest },
      pending_approvals: { count: approvals.length },
      machines: Object.fromEntries(machines.map((m) => [m.status, m._count])),
    };
    // Delivery performance: invoices on or before the order line's delivery date; vendor on-time from ratings.
    const invLines = await tx.invoice.findMany({ where: { company_id: companyId, doc_type: 'INV', status: 'saved', sales_order_id: { not: null } }, select: { doc_date: true, sales_order_id: true } });
    const soDates = await tx.sales_order_line.findMany({ where: { sales_order_id: { in: invLines.map((i) => i.sales_order_id!) } }, select: { sales_order_id: true, delivery_date: true } });
    const onTime = invLines.filter((i) => soDates.filter((l) => l.sales_order_id === i.sales_order_id).every((l) => i.doc_date <= l.delivery_date)).length;
    const vendors = await tx.vendor.findMany({ where: { company_id: companyId, on_time_percent: { not: null } }, select: { on_time_percent: true } });
    metrics.delivery = {
      customer_on_time_percent: invLines.length ? Math.round((onTime / invLines.length) * 1000) / 10 : null,
      vendor_on_time_percent: vendors.length ? Math.round((vendors.reduce((s, v) => s + num(v.on_time_percent), 0) / vendors.length) * 10) / 10 : null,
    };
    for (const [key, value] of Object.entries(metrics)) {
      await tx.dashboard_metric.upsert({ where: { company_id_key: { company_id: companyId, key } }, create: { company_id: companyId, key, value: value as any }, update: { value: value as any } });
    }
  }

  async get(companyId: string, userId: string) {
    const metrics = await this.prisma.dashboard_metric.findMany({ where: { company_id: companyId } });
    const attention = await this.prisma.task.findMany({ where: { company_id: companyId, status: { in: ['open', 'acknowledged'] }, OR: [{ escalation_level: { gt: 0 } }, { priority: 'critical' }, { due_at: { lt: this.clock.now() } }] }, orderBy: [{ impact_amount_paise: { sort: 'desc', nulls: 'last' } }, { due_at: 'asc' }], take: 6 });
    const approvals = await this.prisma.task.findMany({ where: { company_id: companyId, type: 'approval', status: { in: ['open', 'acknowledged'] } }, orderBy: { created_at: 'desc' }, take: 5 });
    // Production vs plan, last 7 days, from production entries vs job-card plan.
    const since = new Date(this.clock.now().getTime() - 7 * 86400000);
    const entries = await this.prisma.production_entry.findMany({ where: { company_id: companyId, start_at: { gte: since } } });
    const days: Record<string, { actual: number; plan: number }> = {};
    for (const e of entries) {
      const k = istDate(e.start_at);
      days[k] = { plan: days[k]?.plan ?? 0, actual: (days[k]?.actual ?? 0) + num(e.good_qty) };
    }
    // Plan = job-card quantities scheduled to finish that day (from the planning board / release).
    const planned = await this.prisma.job_card.findMany({ where: { company_id: companyId, is_outside: false, planned_end: { gte: since } }, select: { planned_end: true, planned_qty: true } });
    for (const j of planned) {
      const k = istDate(j.planned_end!);
      days[k] = { actual: days[k]?.actual ?? 0, plan: (days[k]?.plan ?? 0) + num(j.planned_qty) };
    }
    void userId;
    return { metrics: Object.fromEntries(metrics.map((m) => [m.key, m.value])), attention, approvals, production: days };
  }

  /** Rule-based "Where is SO-2284?" handler (SPEC §6.3); entity lookup first. */
  async ask(companyId: string, q: string): Promise<{ answer: string; link?: string }> {
    const m = q.toUpperCase().match(/\b(SO|WO|PO|INV|JC|NCR|GRN)[-/ ]?([\w/-]*\d+)\b/);
    if (!m) return { answer: 'Ask about a document, for example "Where is SO-2284?"' };
    const no = `${m[1]}-${m[2]}`.replace('--', '-');
    if (m[1] === 'SO') {
      const so = await this.prisma.sales_order.findFirst({ where: { company_id: companyId, doc_no: no }, include: { lines: true } });
      if (!so) return { answer: `I could not find ${no}.` };
      const wos = await this.prisma.work_order.findMany({ where: { sales_order_id: so.id } });
      const done = so.lines.reduce((s, l) => s + num(l.dispatched_qty), 0);
      const total = so.lines.reduce((s, l) => s + num(l.qty), 0);
      return { answer: `${no}: ${so.status.replace(/_/g, ' ')}. ${done}/${total} dispatched. Work orders: ${wos.map((w) => `${w.doc_no} ${w.status}`).join(', ') || 'none'}. Value ${formatINR(so.total_paise, { compact: true })}${so.promised_date ? `, promised ${istDate(so.promised_date)}` : ''}.`, link: `/sales/orders/${so.id}` };
    }
    if (m[1] === 'WO') {
      const wo = await this.prisma.work_order.findFirst({ where: { company_id: companyId, doc_no: no }, include: { job_cards: { orderBy: { seq: 'asc' } } } });
      if (!wo) return { answer: `I could not find ${no}.` };
      const cur = wo.job_cards.find((j) => j.status !== 'completed');
      return { answer: `${no}: ${wo.status.replace(/_/g, ' ')}. ${cur ? `At op ${cur.seq} ${cur.operation_name} (${cur.status}).` : 'All operations done.'} Good ${num(wo.good_qty)} of ${num(wo.qty)}.`, link: `/production/work-orders/${wo.id}` };
    }
    if (m[1] === 'INV') {
      const inv = await this.prisma.invoice.findFirst({ where: { company_id: companyId, doc_no: { contains: m[2] } } });
      if (!inv) return { answer: `I could not find ${no}.` };
      return { answer: `${inv.doc_no}: ${inv.status}, e-invoice ${inv.einvoice_status}. ${formatINR(inv.total_paise - inv.received_paise)} open, due ${istDate(inv.due_date)}.` };
    }
    if (m[1] === 'PO') {
      const po = await this.prisma.purchase_order.findFirst({ where: { company_id: companyId, doc_no: no } });
      if (!po) return { answer: `I could not find ${no}.` };
      return { answer: `${no}: ${po.status.replace(/_/g, ' ')}${po.committed_date ? `, vendor committed ${istDate(po.committed_date)}` : ''}.` };
    }
    return { answer: `Lookups for ${m[1]} are not available yet.` };
  }
}
