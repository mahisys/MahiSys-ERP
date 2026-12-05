import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { addDays, d, istDate } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { AuditService } from '../platform/audit.service';

/**
 * Customer complaints and CAPA (SPEC §8.9, §11 D): containment within 24 h, CAPA with root cause,
 * owner and due date, then an effectiveness check that either closes the CAPA (and its complaint)
 * or reopens it with a fresh action task.
 */
@Injectable()
export class CapaService {
  constructor(private readonly bus: EventBus, private readonly series: NumberSeriesService, private readonly audit: AuditService, private readonly clock: Clock) {}

  async logComplaint(tx: Tx, companyId: string, p: { customer_id: string; item_id?: string; invoice_id?: string; description: string; doc_date: string }) {
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: p.customer_id } });
    if (p.invoice_id) {
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: p.invoice_id } });
      if (inv.customer_id !== cust.id) fail('wrong_customer', 'Invoice belongs to another customer', 'invoice_id');
    }
    const docNo = await this.series.next(tx, companyId, 'complaint', null, d(p.doc_date));
    const row = await tx.customer_complaint.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(p.doc_date), customer_id: cust.id, item_id: p.item_id, invoice_id: p.invoice_id, description: p.description } });
    await this.audit.record(tx, 'customer_complaint', row.id, 'create', undefined, row);
    await this.bus.emit(tx, { type: 'customer_complaint.logged', companyId, entityType: 'customer_complaint', entityId: row.id, payload: { doc_no: docNo, customer_name: cust.name, description: p.description.slice(0, 120) } });
    return row;
  }

  async contain(tx: Tx, complaintId: string, action: string) {
    if (!action?.trim()) fail('action_required', 'Describe the containment action', 'action');
    const c = await tx.customer_complaint.findUniqueOrThrow({ where: { id: complaintId } });
    if (c.status !== 'open') fail('complaint_state', `Complaint ${c.doc_no} is ${c.status}`);
    const r = await tx.customer_complaint.update({ where: { id: c.id }, data: { status: 'contained' } });
    await this.audit.record(tx, 'customer_complaint', c.id, 'contain', c, { ...r, action });
    await this.bus.emit(tx, { type: 'customer_complaint.contained', companyId: c.company_id, entityType: 'customer_complaint', entityId: c.id, payload: { doc_no: c.doc_no, action } });
    return r;
  }

  async open(tx: Tx, companyId: string, p: { ncr_id?: string; complaint_id?: string; root_cause: string; action: string; owner_user_id?: string; due_date: string }) {
    if (!p.ncr_id && !p.complaint_id) fail('source_required', 'A CAPA must come from an NCR or a complaint');
    const docNo = await this.series.next(tx, companyId, 'capa', null, this.clock.now());
    const capa = await tx.capa.create({ data: { company_id: companyId, doc_no: docNo, ncr_id: p.ncr_id, complaint_id: p.complaint_id, root_cause: p.root_cause, action: p.action, owner_user_id: p.owner_user_id ?? actorId(), due_date: d(p.due_date) } });
    await this.audit.record(tx, 'capa', capa.id, 'create', undefined, capa);
    await this.bus.emit(tx, { type: 'capa.opened', companyId, entityType: 'capa', entityId: capa.id, payload: { doc_no: docNo, action: p.action, due_date: p.due_date } });
    return capa;
  }

  async actionDone(tx: Tx, capaId: string, effectivenessDays = 30) {
    const capa = await tx.capa.findUniqueOrThrow({ where: { id: capaId } });
    if (capa.status !== 'open') fail('capa_state', `CAPA ${capa.doc_no} is ${capa.status}`);
    const due = addDays(istDate(this.clock.now()), effectivenessDays);
    const r = await tx.capa.update({ where: { id: capa.id }, data: { status: 'verification', effectiveness_due: d(due) } });
    await this.bus.emit(tx, { type: 'capa.action_done', companyId: capa.company_id, entityType: 'capa', entityId: capa.id, payload: { doc_no: capa.doc_no, effectiveness_due: due } });
    return r;
  }

  async verify(tx: Tx, capaId: string, effective: boolean, note: string) {
    const capa = await tx.capa.findUniqueOrThrow({ where: { id: capaId } });
    if (capa.status !== 'verification') fail('capa_state', 'Mark the action done before checking effectiveness');
    if (!note?.trim()) fail('note_required', 'Record the evidence of effectiveness', 'note');
    if (effective) {
      const r = await tx.capa.update({ where: { id: capa.id }, data: { status: 'closed' } });
      if (capa.complaint_id) await tx.customer_complaint.update({ where: { id: capa.complaint_id }, data: { status: 'closed' } });
      await this.audit.record(tx, 'capa', capa.id, 'close', capa, { ...r, note });
      await this.bus.emit(tx, { type: 'capa.closed', companyId: capa.company_id, entityType: 'capa', entityId: capa.id, payload: { doc_no: capa.doc_no, note } });
      return r;
    }
    const due = addDays(istDate(this.clock.now()), 7);
    const r = await tx.capa.update({ where: { id: capa.id }, data: { status: 'open', due_date: d(due), effectiveness_due: null } });
    await this.audit.record(tx, 'capa', capa.id, 'reopen', capa, { ...r, note });
    await this.bus.emit(tx, { type: 'capa.reopened', companyId: capa.company_id, entityType: 'capa', entityId: capa.id, payload: { doc_no: capa.doc_no, note } });
    // A reopened CAPA needs a fresh action task (rule capa-action listens on capa.opened).
    await this.bus.emit(tx, { type: 'capa.opened', companyId: capa.company_id, entityType: 'capa', entityId: capa.id, payload: { doc_no: capa.doc_no, action: `Rework action (not effective): ${capa.action}`, due_date: due } });
    return r;
  }
}
