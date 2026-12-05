import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { EventBus } from './events.service';
import { fail } from '../../common/errors';
import { Actor, actorId } from '../../common/context';
import { Clock } from '../../common/clock';

/**
 * Approval matrix (SPEC §4.3): per doc type, value band, category and plant → ordered approver roles.
 * Each level emits `approval.requested` (the task engine assigns the approver task) and
 * a decision emits `approval.decided` (closing that task).
 */
@Injectable()
export class ApprovalService {
  constructor(private readonly bus: EventBus, private readonly clock: Clock) {}

  async rolesFor(tx: Tx, companyId: string, docType: string, valuePaise: bigint, plantId: string | null, category?: string | null) {
    const rules = await tx.approval_rule.findMany({ where: { company_id: companyId, doc_type: docType, active: true } });
    const match = rules
      .filter((r) => (!r.plant_id || r.plant_id === plantId) && (!r.category || r.category === category))
      .filter((r) => valuePaise >= r.min_paise && (r.max_paise === null || valuePaise <= r.max_paise))
      .sort((a, b) => Number((b.plant_id ? 2 : 0) + (b.category ? 1 : 0)) - Number((a.plant_id ? 2 : 0) + (a.category ? 1 : 0)));
    return match[0]?.approver_roles ?? [];
  }

  /** Returns the request, or null when no approval is needed. */
  async request(tx: Tx, p: { companyId: string; plantId: string | null; entityType: string; entityId: string; docNo: string; valuePaise: bigint; category?: string | null; reason?: string; roles?: string[] }) {
    const roles = p.roles ?? (await this.rolesFor(tx, p.companyId, p.entityType, p.valuePaise, p.plantId, p.category));
    if (!roles.length) return null;
    const req = await tx.approval_request.create({ data: { company_id: p.companyId, entity_type: p.entityType, entity_id: p.entityId, approver_roles: roles, note: p.reason } });
    await this.bus.emit(tx, {
      type: 'approval.requested', companyId: p.companyId, plantId: p.plantId, entityType: p.entityType, entityId: p.entityId,
      payload: { approval_id: req.id, approver_role: roles[0], level: 1, doc_no: p.docNo, value_paise: p.valuePaise.toString(), reason: p.reason ?? '' },
    });
    return req;
  }

  /** Approve or reject the current level. Returns final status: pending (next level) | approved | rejected. */
  async decide(tx: Tx, a: Actor, approvalId: string, decision: 'approve' | 'reject', note?: string) {
    const req = await tx.approval_request.findUniqueOrThrow({ where: { id: approvalId } });
    if (req.status !== 'pending') fail('approval_closed', 'This approval is already decided');
    const role = req.approver_roles[req.level - 1];
    const holds = a.roles.some((r) => r.role === role || r.role === 'owner' || r.role === 'system_admin');
    if (!holds) fail('not_approver', `Only ${role} can decide this approval`);
    const payloadBase = { approval_id: req.id, level: req.level, decision, related: [{ type: req.entity_type, id: req.entity_id }] };
    if (decision === 'reject') {
      await tx.approval_request.update({ where: { id: req.id }, data: { status: 'rejected', decided_by: actorId(), decided_at: this.clock.now(), note } });
      await this.bus.emit(tx, { type: 'approval.decided', companyId: req.company_id, entityType: req.entity_type, entityId: req.entity_id, payload: { ...payloadBase, final: 'rejected' } });
      return 'rejected' as const;
    }
    if (req.level < req.approver_roles.length) {
      await tx.approval_request.update({ where: { id: req.id }, data: { level: req.level + 1 } });
      await this.bus.emit(tx, { type: 'approval.decided', companyId: req.company_id, entityType: req.entity_type, entityId: req.entity_id, payload: { ...payloadBase, final: 'pending' } });
      await this.bus.emit(tx, {
        type: 'approval.requested', companyId: req.company_id, entityType: req.entity_type, entityId: req.entity_id,
        payload: { approval_id: req.id, approver_role: req.approver_roles[req.level], level: req.level + 1, reason: req.note ?? '' },
      });
      return 'pending' as const;
    }
    await tx.approval_request.update({ where: { id: req.id }, data: { status: 'approved', decided_by: actorId(), decided_at: this.clock.now(), note } });
    await this.bus.emit(tx, { type: 'approval.decided', companyId: req.company_id, entityType: req.entity_type, entityId: req.entity_id, payload: { ...payloadBase, final: 'approved' } });
    return 'approved' as const;
  }

  async pendingFor(tx: Tx, entityType: string, entityId: string) {
    return tx.approval_request.findFirst({ where: { entity_type: entityType, entity_id: entityId, status: 'pending' } });
  }
}
