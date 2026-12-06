import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId, runAsSystem } from '../../common/context';
import { addDays, d, istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { NumberSeriesService } from '../platform/number-series.service';

/**
 * Maintenance and tooling (SPEC §8.10): breakdown tickets (critical), downtime clock,
 * rescheduling with delivery-impact notice, PM schedules shown as blocked board slots, MTBF/MTTR.
 */
@Injectable()
export class MaintenanceService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService, private readonly bus: EventBus, private readonly series: NumberSeriesService, private readonly clock: Clock) {}

  onModuleInit() {
    // Downtime reason "breakdown" routes to maintenance as a ticket (SPEC §8.7).
    this.bus.subscribe('maintenance.breakdown_from_downtime', 'downtime.breakdown', async (e, tx) => {
      await runAsSystem(e.company_id, () => this.reportBreakdown(tx, e.company_id, { machine_id: e.entity_id, symptom: (e.payload as any).note || 'Breakdown reported from shop floor', downtime_entry_id: (e.payload as any).downtime_id, at: e.occurred_at }));
    });
  }

  async reportBreakdown(tx: Tx, companyId: string, p: { machine_id: string; symptom: string; photo_file_id?: string; downtime_entry_id?: string; at?: Date }) {
    const m = await tx.machine.findUniqueOrThrow({ where: { id: p.machine_id } });
    const open = await tx.breakdown_ticket.findFirst({ where: { machine_id: m.id, status: { in: ['open', 'attended'] } } });
    if (open) return open;
    const at = p.at ?? this.clock.now();
    const docNo = await this.series.next(tx, companyId, 'breakdown_ticket', m.plant_id, d(istDate(at)));
    let downtimeId = p.downtime_entry_id;
    if (!downtimeId) {
      const dt = await tx.downtime_entry.create({ data: { company_id: companyId, machine_id: m.id, reason_code: 'breakdown', start_at: at, created_by: actorId() } });
      downtimeId = dt.id;
    }
    const t = await tx.breakdown_ticket.create({ data: { company_id: companyId, plant_id: m.plant_id, doc_no: docNo, machine_id: m.id, reported_by: actorId(), reported_at: at, symptom: p.symptom, photo_file_id: p.photo_file_id, downtime_entry_id: downtimeId } });
    await tx.machine.update({ where: { id: m.id }, data: { status: 'down' } });
    // Jobs booked on the machine are at risk: list affected orders for the delivery-impact notice.
    const slots = await tx.schedule_slot.findMany({ where: { machine_id: m.id, end_at: { gte: at }, kind: 'job' } });
    const cards = await tx.job_card.findMany({ where: { id: { in: slots.map((s) => s.job_card_id!).filter(Boolean) } }, include: { work_order: true } });
    const sos = await tx.sales_order.findMany({ where: { id: { in: cards.map((c) => c.work_order.sales_order_id!).filter(Boolean) } } });
    await this.bus.emit(tx, { type: 'machine.breakdown_reported', companyId, plantId: m.plant_id, entityType: 'breakdown_ticket', entityId: t.id, payload: { doc_no: docNo, machine_code: m.code, symptom: p.symptom, affected_jobs: cards.map((c) => c.doc_no), affected_orders: sos.map((s) => s.doc_no) } });
    return t;
  }

  async attend(tx: Tx, ticketId: string) {
    const t = await tx.breakdown_ticket.update({ where: { id: ticketId }, data: { status: 'attended', attended_at: this.clock.now() } });
    await this.bus.emit(tx, { type: 'breakdown.attended', companyId: t.company_id, plantId: t.plant_id, entityType: 'breakdown_ticket', entityId: t.id, payload: { doc_no: t.doc_no } });
    return t;
  }

  async close(tx: Tx, ticketId: string, cause: string, spares: Array<{ item_id: string; qty: number }> = []) {
    if (!cause?.trim()) fail('cause_required', 'Record the cause before closing', 'cause');
    const now = this.clock.now();
    const t = await tx.breakdown_ticket.update({ where: { id: ticketId }, data: { status: 'closed', closed_at: now, cause, spares: spares as any, attended_at: undefined } });
    if (t.downtime_entry_id) await tx.downtime_entry.update({ where: { id: t.downtime_entry_id }, data: { end_at: now } });
    await tx.machine.update({ where: { id: t.machine_id }, data: { status: 'running' } });
    await this.bus.emit(tx, { type: 'breakdown.closed', companyId: t.company_id, plantId: t.plant_id, entityType: 'breakdown_ticket', entityId: t.id, payload: { doc_no: t.doc_no, cause, downtime_minutes: Math.round((now.getTime() - t.reported_at.getTime()) / 60000) } });
    return t;
  }

  /** MTBF / MTTR from closed tickets in a window (hours). */
  async reliability(machineId: string, from: Date, to: Date) {
    const ts = await this.prisma.breakdown_ticket.findMany({ where: { machine_id: machineId, reported_at: { gte: from, lte: to }, status: 'closed' } });
    const hours = (to.getTime() - from.getTime()) / 3600000;
    const repair = ts.reduce((s, t) => s + (t.closed_at!.getTime() - t.reported_at.getTime()) / 3600000, 0);
    return { breakdowns: ts.length, mtbf_hours: ts.length ? Math.round(((hours - repair) / ts.length) * 10) / 10 : null, mttr_hours: ts.length ? Math.round((repair / ts.length) * 10) / 10 : null };
  }

  /** Daily job: PM due (calendar or run-hours) → task + blocked slot on the board. */
  async generatePmDue(tx: Tx, companyId: string) {
    const today = istDate(this.clock.now());
    const pms = await tx.pm_schedule.findMany({ where: { company_id: companyId } });
    let n = 0;
    for (const pm of pms) {
      const m = await tx.machine.findUniqueOrThrow({ where: { id: pm.machine_id } });
      const dueByDate = pm.basis === 'calendar' && pm.next_due && istDate(pm.next_due) <= addDays(today, 7);
      const dueByHours = pm.basis === 'run_hours' && pm.interval_hours && num(m.run_hours) - num(pm.last_done_hours) >= pm.interval_hours;
      if (!dueByDate && !dueByHours) continue;
      const already = await tx.schedule_slot.findFirst({ where: { machine_id: m.id, kind: 'pm', ref_id: pm.id, start_at: { gte: d(today) } } });
      if (already) continue;
      const start = new Date(`${pm.next_due ? istDate(pm.next_due) : today}T06:00:00+05:30`);
      await tx.schedule_slot.create({ data: { company_id: companyId, machine_id: m.id, kind: 'pm', ref_id: pm.id, start_at: start, end_at: new Date(start.getTime() + pm.duration_minutes * 60000) } });
      await this.bus.emit(tx, { type: 'pm.due', companyId, plantId: m.plant_id, entityType: 'pm_schedule', entityId: pm.id, payload: { machine_code: m.code, name: pm.name, due: pm.next_due ? istDate(pm.next_due) : today } });
      n++;
    }
    return n;
  }

  async completePm(tx: Tx, pmId: string) {
    const pm = await tx.pm_schedule.findUniqueOrThrow({ where: { id: pmId } });
    const m = await tx.machine.findUniqueOrThrow({ where: { id: pm.machine_id } });
    const today = istDate(this.clock.now());
    const r = await tx.pm_schedule.update({ where: { id: pmId }, data: { last_done_at: this.clock.now(), last_done_hours: m.run_hours, next_due: pm.interval_days ? d(addDays(today, pm.interval_days)) : null } });
    await this.bus.emit(tx, { type: 'pm.completed', companyId: pm.company_id, plantId: m.plant_id, entityType: 'pm_schedule', entityId: pm.id, payload: { machine_code: m.code } });
    return r;
  }
}
