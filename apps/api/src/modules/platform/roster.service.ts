import { Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { CalendarService } from './calendar.service';

/**
 * Owner by role, not name (SPEC §6.2): role + plant + shift -> rostered user,
 * then the backup, then any holder of the role in the plant, then the role's head.
 */
@Injectable()
export class RosterService {
  constructor(private readonly calendar: CalendarService) {}

  async resolve(tx: Tx, companyId: string, roleCode: string, plantId: string | null, at: Date, depth = 0): Promise<{ userId: string | null; backupUserId: string | null; resolvedRole: string }> {
    const shift = await this.calendar.currentShift(plantId, at, tx);
    const day = new Date(at.toISOString().slice(0, 10) + 'T00:00:00Z');
    const rows = await tx.roster.findMany({
      where: {
        company_id: companyId,
        role_code: roleCode,
        ...(plantId ? { plant_id: plantId } : {}),
        valid_from: { lte: day },
        OR: [{ valid_to: null }, { valid_to: { gte: day } }],
      },
    });
    // Most specific first: a dated row (e.g. today's HRMS roster) beats a standing one; newer beats older.
    rows.sort((a, b) => Number(!!b.valid_to) - Number(!!a.valid_to) || b.valid_from.getTime() - a.valid_from.getTime());
    const pick = rows.find((r) => r.shift_code === shift) ?? rows.find((r) => r.shift_code === null) ?? rows[0];
    if (pick) {
      const u = await tx.user.findUnique({ where: { id: pick.user_id } });
      if (u?.active) return { userId: u.id, backupUserId: pick.backup_user_id, resolvedRole: roleCode };
      if (pick.backup_user_id) return { userId: pick.backup_user_id, backupUserId: null, resolvedRole: roleCode };
    }
    const holder = await tx.role_assignment.findFirst({
      where: { company_id: companyId, role_code: roleCode, OR: [{ plant_id: plantId }, { plant_id: null }], user: { active: true } },
    });
    if (holder) return { userId: holder.user_id, backupUserId: null, resolvedRole: roleCode };
    if (depth < 3) {
      const role = await tx.role.findFirst({ where: { company_id: companyId, code: roleCode } });
      if (role?.head_role) return this.resolve(tx, companyId, role.head_role, plantId, at, depth + 1);
    }
    return { userId: null, backupUserId: null, resolvedRole: roleCode };
  }

  /** All active users holding a role (for "also notified"). */
  async usersInRole(tx: Tx, companyId: string, roleCode: string, plantId: string | null): Promise<string[]> {
    const rows = await tx.role_assignment.findMany({
      where: { company_id: companyId, role_code: roleCode, OR: [{ plant_id: plantId }, { plant_id: null }], user: { active: true } },
      select: { user_id: true },
    });
    return [...new Set(rows.map((r) => r.user_id))];
  }
}
