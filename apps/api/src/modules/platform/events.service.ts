import { Clock } from '../../common/clock';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, Tx } from '../../common/prisma.service';
import { ctx } from '../../common/context';

/** Event shape (SPEC §3.4). */
export interface DomainEvent<P = any> {
  id: string;
  type: string;
  occurred_at: Date;
  company_id: string;
  plant_id: string | null;
  actor_id: string | null;
  entity_type: string;
  entity_id: string;
  payload: P;
}

export interface EmitInput {
  type: string;
  companyId: string;
  plantId?: string | null;
  entityType: string;
  entityId: string;
  payload?: Record<string, unknown>;
  occurredAt?: Date;
}

export type Subscriber = (e: DomainEvent, tx: Tx) => Promise<void>;

const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? {}, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

/**
 * Transactional outbox. `emit` writes the event in the caller's transaction (SPEC §3.4);
 * `dispatchPending` delivers each event to every subscriber exactly once
 * (event_consumption makes consumers idempotent under replay).
 */
@Injectable()
export class EventBus {
  private readonly log = new Logger('EventBus');
  private readonly subscribers: Array<{ name: string; pattern: string | RegExp; fn: Subscriber }> = [];

  constructor(private readonly prisma: PrismaService, private readonly clock: Clock) {}

  subscribe(name: string, pattern: string | RegExp, fn: Subscriber) {
    this.subscribers.push({ name, pattern, fn });
  }

  async emit(tx: Tx, e: EmitInput): Promise<string> {
    const row = await tx.outbox_event.create({
      data: {
        type: e.type,
        company_id: e.companyId,
        plant_id: e.plantId ?? null,
        actor_id: ctx().actor?.userId && ctx().actor!.userId !== '00000000-0000-0000-0000-000000000000' ? ctx().actor!.userId : null,
        entity_type: e.entityType,
        entity_id: e.entityId,
        payload: json(e.payload),
        // Real time comes from the database (identical within a transaction); a fixed clock wins in tests.
        ...(e.occurredAt ? { occurred_at: e.occurredAt } : this.clock.fixedNow() ? { occurred_at: this.clock.fixedNow()! } : {}),
      },
    });
    return row.id;
  }

  private matches(p: string | RegExp, type: string) {
    if (p instanceof RegExp) return p.test(type);
    if (p === '*') return true;
    if (p.endsWith('.*')) return type.startsWith(p.slice(0, -1));
    return p === type;
  }

  /** Deliver undelivered events in order. Returns number of events processed. */
  async dispatchPending(limit = 200): Promise<number> {
    let processed = 0;
    // Loop because subscribers may emit follow-up events.
    for (let round = 0; round < 50; round++) {
      const batch = await this.prisma.outbox_event.findMany({
        where: { dispatched_at: null, attempts: { lt: 10 } },
        orderBy: { seq: 'asc' },
        take: limit,
      });
      if (!batch.length) break;
      for (const row of batch) {
        await this.deliver(row as unknown as DomainEvent);
        processed++;
      }
    }
    return processed;
  }

  /** Deliver one event to all matching subscribers; each consumer runs in its own transaction. */
  async deliver(e: DomainEvent) {
    let failed: string | null = null;
    for (const s of this.subscribers) {
      if (!this.matches(s.pattern, e.type)) continue;
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const done = await tx.event_consumption.findUnique({ where: { event_id_consumer: { event_id: e.id, consumer: s.name } } });
            if (done) return;
            await s.fn(e, tx);
            await tx.event_consumption.create({ data: { event_id: e.id, consumer: s.name } });
          },
          { timeout: 30000 },
        );
      } catch (err: any) {
        failed = `${s.name}: ${err?.message ?? err}`;
        this.log.error(JSON.stringify({ event: e.type, id: e.id, consumer: s.name, error: err?.message }));
      }
    }
    await this.prisma.outbox_event.update({
      where: { id: e.id },
      data: failed ? { attempts: { increment: 1 }, last_error: failed } : { dispatched_at: new Date(), attempts: { increment: 1 }, last_error: null },
    });
  }

  /** Re-deliver an already dispatched event (used to prove idempotency). */
  async replay(eventId: string) {
    const row = await this.prisma.outbox_event.findUniqueOrThrow({ where: { id: eventId } });
    await this.deliver(row as unknown as DomainEvent);
  }
}
