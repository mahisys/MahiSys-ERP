import { Inject, Injectable } from '@nestjs/common';
import { Tx } from '../../common/prisma.service';
import { MessagingAdapter } from '@mahisys/integrations';
import { CalendarService } from './calendar.service';
import { Clock } from '../../common/clock';

export const MESSAGING_ADAPTERS = 'MESSAGING_ADAPTERS';

export interface NotifyInput {
  companyId: string;
  plantId?: string | null;
  userId?: string | null;
  to?: string; // raw address for external parties (vendor WhatsApp, customer email)
  channels: string[];
  template: string;
  params: Record<string, string>;
  buttons?: Array<{ id: string; title: string }>;
  critical?: boolean;
  dedupeKey?: string;
}

/**
 * Notification service (SPEC §6.3). Modules never call it directly; the task engine does.
 * Quiet rules: non-critical messages outside shift hours are held for the digest.
 * dedupe_key makes replays idempotent.
 */
@Injectable()
export class NotificationService {
  constructor(
    @Inject(MESSAGING_ADAPTERS) private readonly adapters: Record<string, MessagingAdapter>,
    private readonly calendar: CalendarService,
    private readonly clock: Clock,
  ) {}

  async notify(tx: Tx, n: NotifyInput): Promise<number> {
    let count = 0;
    const user = n.userId ? await tx.user.findUnique({ where: { id: n.userId } }) : null;
    const shift = n.plantId ? await this.calendar.currentShift(n.plantId, this.clock.now(), tx) : 'any';
    const hold = !n.critical && shift === null;
    for (const channel of n.channels) {
      const to = n.to ?? (channel === 'email' ? user?.email : channel === 'push' || channel === 'app' ? user?.id : user?.mobile) ?? null;
      if (!to) continue;
      const dedupe = n.dedupeKey ? `${n.dedupeKey}:${channel}:${to}` : null;
      if (dedupe && (await tx.notification_log.findUnique({ where: { dedupe_key: dedupe } }))) continue;
      const log = await tx.notification_log.create({
        data: { company_id: n.companyId, channel, to, template: n.template, payload: { params: n.params, buttons: n.buttons ?? [] }, status: hold ? 'held' : 'queued', dedupe_key: dedupe },
      });
      if (!hold) {
        const adapter = this.adapters[channel === 'app' ? 'push' : channel];
        try {
          const r = adapter ? await adapter.send({ to, template: n.template, params: n.params, buttons: n.buttons }) : { providerRef: 'in-app' };
          await tx.notification_log.update({ where: { id: log.id }, data: { status: 'sent', provider_ref: r.providerRef, sent_at: this.clock.now() } });
        } catch (e: any) {
          await tx.notification_log.update({ where: { id: log.id }, data: { status: 'failed', error: String(e?.message ?? e) } });
        }
      }
      count++;
    }
    return count;
  }

  /** Flush held messages as one digest per recipient (daily digest / start of shift). */
  async flushDigest(tx: Tx, companyId: string): Promise<number> {
    const held = await tx.notification_log.findMany({ where: { company_id: companyId, status: 'held' }, orderBy: { created_at: 'asc' } });
    const byTo = new Map<string, typeof held>();
    for (const h of held) byTo.set(`${h.channel}|${h.to}`, [...(byTo.get(`${h.channel}|${h.to}`) ?? []), h]);
    for (const [k, rows] of byTo) {
      const [channel, to] = k.split('|');
      const adapter = this.adapters[channel === 'app' ? 'push' : channel];
      const lines = rows.map((r) => (r.payload as any)?.params?.title ?? r.template).join('\n');
      const res = adapter ? await adapter.send({ to, template: 'daily_digest', params: { count: String(rows.length), lines } }) : { providerRef: 'in-app' };
      await tx.notification_log.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'sent', provider_ref: res.providerRef, sent_at: this.clock.now() } });
    }
    return held.length;
  }
}
