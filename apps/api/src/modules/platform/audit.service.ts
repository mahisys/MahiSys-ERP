import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { ctx } from '../../common/context';

const jsonSafe = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))));

/** Full audit trail on every write (SPEC §2.9): who, when, old, new, IP/device. */
@Injectable()
export class AuditService {
  async record(tx: Tx, entityType: string, entityId: string, action: string, oldValue?: unknown, newValue?: unknown) {
    const c = ctx();
    await tx.audit_log.create({
      data: {
        company_id: c.actor?.companyId ?? null,
        actor_id: c.actor?.userId && c.actor.userId !== '00000000-0000-0000-0000-000000000000' ? c.actor.userId : null,
        entity_type: entityType,
        entity_id: entityId,
        action,
        old_value: jsonSafe(oldValue),
        new_value: jsonSafe(newValue),
        ip: c.ip,
        device: c.device,
        request_id: c.requestId,
      },
    });
  }
}
