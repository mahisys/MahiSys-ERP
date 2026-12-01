import { Injectable, OnModuleInit } from '@nestjs/common';
import { addWorkingMinutes } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { Clock } from '../../common/clock';
import { DomainEvent, EventBus } from './events.service';
import { RosterService } from './roster.service';
import { NotificationService } from './notification.service';
import { CalendarService } from './calendar.service';
import { fail } from '../../common/errors';

/** workflow_rule.conditions item */
export interface RuleCondition {
  field: string; // dotted path into {event, payload}
  op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'exists' | 'truthy' | 'falsy';
  value?: unknown;
}

/** workflow_rule.actions item */
export type RuleAction =
  | {
      kind: 'task';
      task_type: string;
      title: string; // template with {{payload.x}}
      owner_role?: string; // fixed role, or
      owner_role_path?: string; // dotted path in payload (e.g. approval roles)
      closes_on: string[];
      actions?: string[];
      priority?: 'low' | 'normal' | 'high' | 'critical';
      entity?: { type: string; id_path: string };
      impact_amount_path?: string;
      impact_date_path?: string;
      /** Fixed due date from the payload (YYYY-MM-DD → 17:00 IST, or ISO instant) instead of the SLA. */
      due_at_path?: string;
      /** Shift the due date from due_at_path by this many minutes (e.g. -43200 = 30 days before). */
      due_offset_minutes?: number;
      notify_roles?: string[]; // "also notified"
    }
  | { kind: 'notify'; roles: string[]; template: string; title: string; critical?: boolean; channels?: string[] }
  | { kind: 'notify_party'; to_path: string; channel: string; template: string; title: string };

export interface EscalationStep {
  after_minutes: number; // minutes after due (or after previous step)
  to_role: string;
}

const get = (o: any, path: string) => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);

export function renderTemplate(t: string, scope: any) {
  return t.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, p) => {
    const v = get(scope, p);
    return v === undefined || v === null ? '' : String(v);
  });
}

export function evaluateConditions(conds: RuleCondition[], scope: any): boolean {
  return (conds ?? []).every((c) => {
    const v = get(scope, c.field);
    switch (c.op) {
      case 'eq': return v === c.value || String(v) === String(c.value);
      case 'ne': return !(v === c.value || String(v) === String(c.value));
      case 'gt': return Number(v) > Number(c.value);
      case 'gte': return Number(v) >= Number(c.value);
      case 'lt': return Number(v) < Number(c.value);
      case 'lte': return Number(v) <= Number(c.value);
      case 'in': return Array.isArray(c.value) && c.value.map(String).includes(String(v));
      case 'exists': return v !== undefined && v !== null;
      case 'truthy': return !!v;
      case 'falsy': return !v;
      default: return false;
    }
  });
}

/**
 * The task and workflow engine (SPEC §6). Subscribes to every domain event:
 *  1. auto-closes open tasks whose closing event arrived for the same entity (or a related one);
 *  2. matches active workflow rules and executes their actions (task / notify).
 * Timers (reminders, escalations) are driven by `tick(now)`, run every minute by the worker
 * and directly by tests with a fake clock. Idempotent: the unique key
 * (source_event_id, rule_id, type) prevents duplicates on replay.
 */
@Injectable()
export class TaskEngine implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBus,
    private readonly roster: RosterService,
    private readonly notifications: NotificationService,
    private readonly calendar: CalendarService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.bus.subscribe('task-engine', '*', (e, tx) => this.handle(e, tx));
  }

  async handle(e: DomainEvent, tx: Tx) {
    await this.autoClose(e, tx);
    const rules = await this.activeRules(tx, e.company_id, e.type);
    const scope = { event: e, payload: e.payload ?? {} };
    for (const rule of rules) {
      if (!evaluateConditions(rule.conditions as any, scope)) continue;
      for (const action of rule.actions as unknown as RuleAction[]) {
        await this.execute(tx, e, rule.id, action, scope);
      }
    }
  }

  /** Latest active version per rule key. Changes apply to new events only (SPEC §6.4). */
  async activeRules(tx: Tx, companyId: string, eventType: string) {
    const rows = await tx.workflow_rule.findMany({ where: { company_id: companyId, trigger_event: eventType }, orderBy: { version: 'desc' } });
    const seen = new Set<string>();
    return rows.filter((r) => {
      if (seen.has(r.key)) return false;
      seen.add(r.key);
      return r.active;
    });
  }

  private related(e: DomainEvent): Array<{ type: string; id: string }> {
    const rel = ((e.payload as any)?.related ?? []) as Array<{ type: string; id: string }>;
    return [{ type: e.entity_type, id: e.entity_id }, ...rel];
  }

  async autoClose(e: DomainEvent, tx: Tx) {
    const ents = this.related(e);
    const open = await tx.task.findMany({
      where: {
        company_id: e.company_id,
        status: { in: ['open', 'acknowledged'] },
        closes_on: { has: e.type },
        OR: ents.map((x) => ({ entity_type: x.type, entity_id: x.id })),
      },
    });
    for (const t of open) {
      const p = (e.payload ?? {}) as any;
      const tp = ((t.context as any)?.payload ?? {}) as any;
      if (t.type === 'approval' && e.type === 'approval.decided' && p.approval_id && (tp.approval_id !== p.approval_id || Number(tp.level) !== Number(p.level))) continue;
      await tx.task.update({ where: { id: t.id }, data: { status: 'done', done_at: e.occurred_at, closed_by_event_id: e.id, next_reminder_at: null, next_escalation_at: null } });
      await tx.task_event.create({ data: { task_id: t.id, kind: 'closed', note: `Closed by ${e.type}` } });
    }
  }

  async execute(tx: Tx, e: DomainEvent, ruleId: string, a: RuleAction, scope: any) {
    if (a.kind === 'task') {
      const role = a.owner_role ?? (a.owner_role_path ? String(get(scope, a.owner_role_path)) : undefined);
      if (!role) return;
      const entityType = a.entity ? a.entity.type : e.entity_type;
      const entityId = a.entity ? String(get(scope, a.entity.id_path)) : e.entity_id;
      await this.createTask(tx, {
        companyId: e.company_id,
        plantId: e.plant_id,
        type: a.task_type,
        title: renderTemplate(a.title, scope),
        ownerRole: role,
        entityType,
        entityId,
        closesOn: a.closes_on,
        actions: a.actions ?? [],
        priority: a.priority ?? 'normal',
        sourceEventId: e.id,
        ruleId,
        at: e.occurred_at,
        impactPaise: a.impact_amount_path ? toBig(get(scope, a.impact_amount_path)) : null,
        impactDate: a.impact_date_path ? toDate(get(scope, a.impact_date_path)) : null,
        context: { event: e.type, payload: e.payload },
        notifyRoles: a.notify_roles ?? [],
        dueAt: a.due_at_path ? dueFrom(get(scope, a.due_at_path), a.due_offset_minutes ?? 0) : undefined,
      });
    } else if (a.kind === 'notify') {
      for (const role of a.roles) {
        for (const uid of await this.roster.usersInRole(tx, e.company_id, role, e.plant_id)) {
          await this.notifications.notify(tx, {
            companyId: e.company_id, plantId: e.plant_id, userId: uid, channels: a.channels ?? ['whatsapp', 'app'],
            template: a.template, params: { title: renderTemplate(a.title, scope) }, critical: a.critical, dedupeKey: `ev:${e.id}:${ruleId}:${role}`,
          });
        }
      }
    } else if (a.kind === 'notify_party') {
      const to = get(scope, a.to_path);
      if (to) {
        await this.notifications.notify(tx, {
          companyId: e.company_id, plantId: null, to: String(to), channels: [a.channel], template: a.template,
          params: { title: renderTemplate(a.title, scope) }, critical: true, dedupeKey: `ev:${e.id}:${ruleId}:party`,
        });
      }
    }
  }

  async createTask(
    tx: Tx,
    t: {
      companyId: string; plantId: string | null; type: string; title: string; ownerRole: string;
      entityType?: string | null; entityId?: string | null; closesOn: string[]; actions: string[];
      priority: string; sourceEventId?: string | null; ruleId?: string | null; at: Date;
      impactPaise?: bigint | null; impactDate?: Date | null; context?: any; notifyRoles?: string[];
      createdBy?: string | null; dueAt?: Date;
    },
  ) {
    if (t.sourceEventId && t.ruleId) {
      const dup = await tx.task.findUnique({ where: { source_event_id_rule_id_type: { source_event_id: t.sourceEventId, rule_id: t.ruleId, type: t.type } } });
      if (dup) return dup;
    }
    const sla = await this.slaFor(tx, t.companyId, t.type, t.plantId);
    const { cal } = await this.calendar.forPlant(t.plantId, tx);
    const dueAt = t.dueAt ?? (sla.calendar === 'clock' ? new Date(t.at.getTime() + sla.due_after_minutes * 60000) : addWorkingMinutes(t.at, sla.due_after_minutes, cal));
    const owner = await this.roster.resolve(tx, t.companyId, t.ownerRole, t.plantId, t.at);
    const steps = (sla.escalation_steps as unknown as EscalationStep[]) ?? [];
    const task = await tx.task.create({
      data: {
        company_id: t.companyId,
        plant_id: t.plantId,
        type: t.type,
        title: t.title,
        entity_type: t.entityType ?? null,
        entity_id: t.entityId ?? null,
        owner_role: t.ownerRole,
        owner_user_id: owner.userId,
        backup_user_id: owner.backupUserId,
        priority: sla.critical ? 'critical' : t.priority,
        created_at: t.at,
        created_by: t.createdBy ?? null,
        due_at: dueAt,
        closes_on: t.closesOn,
        source_event_id: t.sourceEventId ?? null,
        rule_id: t.ruleId ?? null,
        impact_amount_paise: t.impactPaise ?? null,
        impact_date: t.impactDate ?? null,
        actions: t.actions,
        context: t.context ?? {},
        next_reminder_at: nextReminder(t.at, dueAt, sla.reminder_offsets, sla.overdue_repeat_minutes, t.at),
        next_escalation_at: steps.length ? new Date(dueAt.getTime() + steps[0].after_minutes * 60000) : null,
      },
    });
    await tx.task_event.create({ data: { task_id: task.id, kind: 'created', to_user_id: owner.userId, note: `Owner role ${t.ownerRole}` } });
    // Reminder ladder starts "on creation".
    if (owner.userId) {
      await this.notifications.notify(tx, {
        companyId: t.companyId, plantId: t.plantId, userId: owner.userId, channels: sla.channels.length ? sla.channels : ['app'],
        template: 'task_created', params: { title: t.title, due: dueAt.toISOString() }, critical: sla.critical,
        buttons: t.actions.map((x) => ({ id: `task:${task.id}:${x}`, title: x })), dedupeKey: `task:${task.id}:created`,
      });
    }
    for (const role of t.notifyRoles ?? []) {
      for (const uid of await this.roster.usersInRole(tx, t.companyId, role, t.plantId)) {
        if (uid === owner.userId) continue;
        await this.notifications.notify(tx, {
          companyId: t.companyId, plantId: t.plantId, userId: uid, channels: ['app'], template: 'fyi',
          params: { title: t.title }, critical: sla.critical, dedupeKey: `task:${task.id}:fyi:${uid}`,
        });
      }
    }
    return task;
  }

  async slaFor(tx: Tx, companyId: string, type: string, plantId: string | null) {
    const rows = await tx.sla_rule.findMany({ where: { company_id: companyId, task_type: type } });
    const r = rows.find((x) => x.plant_id === plantId) ?? rows.find((x) => x.plant_id === null);
    // ASSUMPTION: a task type without an SLA rule is due in 8 working hours with no escalation.
    return (
      r ?? { due_after_minutes: 480, calendar: 'working', reminder_offsets: [], overdue_repeat_minutes: 240, escalation_steps: [] as any, channels: ['app'], quiet_hours: true, critical: false }
    );
  }

  /** Reminder and escalation timers. Safe to call repeatedly (reconciler). */
  async tick(now: Date = this.clock.now()): Promise<{ reminded: number; escalated: number }> {
    let reminded = 0;
    let escalated = 0;
    const due = await this.prisma.task.findMany({
      where: { status: { in: ['open', 'acknowledged'] }, OR: [{ next_reminder_at: { lte: now } }, { next_escalation_at: { lte: now } }] },
      take: 500,
    });
    for (const t of due) {
      await this.prisma.tx(async (tx) => {
        const sla = await this.slaFor(tx, t.company_id, t.type, t.plant_id);
        const data: any = {};
        if (t.next_reminder_at && t.next_reminder_at <= now && t.owner_user_id) {
          const overdue = now >= t.due_at;
          await this.notifications.notify(tx, {
            companyId: t.company_id, plantId: t.plant_id, userId: t.owner_user_id, channels: sla.channels.length ? sla.channels : ['app'],
            template: overdue ? 'task_overdue' : 'task_reminder', params: { title: t.title, due: t.due_at.toISOString() }, critical: sla.critical,
            buttons: t.actions.map((x) => ({ id: `task:${t.id}:${x}`, title: x })), dedupeKey: `task:${t.id}:rem:${t.next_reminder_at.toISOString()}`,
          });
          await tx.task_event.create({ data: { task_id: t.id, kind: 'reminded', at: now, to_user_id: t.owner_user_id, channel: sla.channels[0] ?? 'app' } });
          data.next_reminder_at = nextReminder(t.created_at, t.due_at, sla.reminder_offsets, sla.overdue_repeat_minutes, new Date(t.next_reminder_at.getTime() + 1000), now);
          reminded++;
        } else if (t.next_reminder_at && t.next_reminder_at <= now) {
          data.next_reminder_at = nextReminder(t.created_at, t.due_at, sla.reminder_offsets, sla.overdue_repeat_minutes, new Date(now.getTime() + 1000), now);
        }
        const steps = (sla.escalation_steps as unknown as EscalationStep[]) ?? [];
        if (t.next_escalation_at && t.next_escalation_at <= now && t.escalation_level < steps.length) {
          const step = steps[t.escalation_level];
          const target = await this.roster.resolve(tx, t.company_id, step.to_role, t.plant_id, now);
          const level = t.escalation_level + 1;
          if (target.userId) {
            await this.notifications.notify(tx, {
              companyId: t.company_id, plantId: t.plant_id, userId: target.userId, channels: sla.channels.length ? sla.channels : ['app'],
              template: 'task_escalated',
              params: { title: t.title, level: String(level), owner_role: t.owner_role, due: t.due_at.toISOString(), context: JSON.stringify((t.context as any)?.payload ?? {}).slice(0, 500) },
              critical: true, dedupeKey: `task:${t.id}:esc:${level}`,
            });
          }
          await tx.task_event.create({ data: { task_id: t.id, kind: 'escalated', at: now, to_user_id: target.userId, note: `Level ${level} → ${step.to_role}` } });
          data.escalation_level = level;
          const nextStep = steps[level];
          data.next_escalation_at = nextStep ? new Date(t.next_escalation_at.getTime() + nextStep.after_minutes * 60000) : null;
          escalated++;
        }
        if (Object.keys(data).length) await tx.task.update({ where: { id: t.id }, data });
      });
    }
    return { reminded, escalated };
  }

  // ── one-tap actions (SPEC §6.2) ──
  async acknowledge(taskId: string, userId: string) {
    return this.prisma.tx(async (tx) => {
      const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      if (t.status !== 'open') fail('task_state', 'Only open tasks can be acknowledged');
      await tx.task_event.create({ data: { task_id: taskId, kind: 'acknowledged', to_user_id: userId } });
      return tx.task.update({ where: { id: taskId }, data: { status: 'acknowledged' } });
    });
  }

  async reschedule(taskId: string, userId: string, newDue: Date, reason: string) {
    if (!reason?.trim()) fail('reason_required', 'Give a reason to reschedule', 'reason');
    return this.prisma.tx(async (tx) => {
      const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      const sla = await this.slaFor(tx, t.company_id, t.type, t.plant_id);
      const steps = (sla.escalation_steps as unknown as EscalationStep[]) ?? [];
      await tx.task_event.create({ data: { task_id: taskId, kind: 'rescheduled', to_user_id: userId, note: reason } });
      return tx.task.update({
        where: { id: taskId },
        data: {
          due_at: newDue,
          next_reminder_at: nextReminder(t.created_at, newDue, sla.reminder_offsets, sla.overdue_repeat_minutes, this.clock.now()),
          next_escalation_at: steps[t.escalation_level] ? new Date(newDue.getTime() + steps[t.escalation_level].after_minutes * 60000) : null,
        },
      });
    });
  }

  async reassign(taskId: string, toUserId: string, note?: string) {
    return this.prisma.tx(async (tx) => {
      await tx.task_event.create({ data: { task_id: taskId, kind: 'reassigned', to_user_id: toUserId, note } });
      return tx.task.update({ where: { id: taskId }, data: { owner_user_id: toUserId } });
    });
  }

  /** Ad-hoc tasks are the only ones a user may close by hand (SPEC §2.3). */
  async completeAdHoc(taskId: string, userId: string) {
    return this.prisma.tx(async (tx) => {
      const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      if (t.type !== 'ad_hoc') fail('system_task', 'System tasks close automatically when the document moves');
      await tx.task_event.create({ data: { task_id: taskId, kind: 'closed', to_user_id: userId, note: 'Completed by user' } });
      return tx.task.update({ where: { id: taskId }, data: { status: 'done', done_at: this.clock.now(), next_reminder_at: null, next_escalation_at: null } });
    });
  }
}

const dueFrom = (v: unknown, offsetMin: number): Date | undefined => {
  if (!v) return undefined;
  const s = String(v);
  const base = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T17:00:00+05:30`) : new Date(s);
  return new Date(base.getTime() + offsetMin * 60000);
};
const toBig = (v: unknown): bigint | null => (v === undefined || v === null || v === '' ? null : BigInt(v as any));
const toDate = (v: unknown): Date | null => (v ? new Date(String(v)) : null);

/**
 * Next reminder strictly after `after`: offsets before due, at due, then repeating while overdue.
 * The creation-time notice is sent by createTask itself.
 */
export function nextReminder(created: Date, due: Date, offsetsBefore: number[], overdueRepeat: number, after: Date, _now?: Date): Date | null {
  const cands = [...(offsetsBefore ?? []).map((m) => new Date(due.getTime() - m * 60000)), due]
    .filter((x) => x > created && x > after)
    .sort((a, b) => a.getTime() - b.getTime());
  if (cands.length) return cands[0];
  if (!overdueRepeat || overdueRepeat <= 0) return null;
  const k = Math.floor((after.getTime() - due.getTime()) / (overdueRepeat * 60000)) + 1;
  return new Date(due.getTime() + Math.max(1, k) * overdueRepeat * 60000);
}
