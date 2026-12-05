import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaClient, seedMasters, SeedResult } from '@mahisys/db';
import { MockGspAdapter, MockMessagingAdapter } from '@mahisys/integrations';
import { createApp } from '../src/main';
import { EventBus } from '../src/modules/platform/events.service';
import { TaskEngine } from '../src/modules/platform/task-engine.service';
import { Clock } from '../src/common/clock';
import { GSP_ADAPTER } from '../src/modules/dispatch/einvoice.service';
import { MESSAGING_ADAPTERS } from '../src/modules/platform/notification.service';
import { PrismaService } from '../src/common/prisma.service';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://mahisys:mahisys@localhost:5432/mahisys_erp_test';

export interface Ctx {
  app: INestApplication;
  prisma: PrismaService;
  seed: SeedResult;
  tokens: Record<string, string>;
  clock: Clock;
  bus: EventBus;
  engine: TaskEngine;
  gsp: MockGspAdapter;
  whatsapp: MockMessagingAdapter;
  as: (role: string) => {
    get: (url: string) => request.Test;
    post: (url: string, body?: any) => request.Test;
    put: (url: string, body?: any) => request.Test;
  };
  /** Deliver all pending outbox events (the worker does this in production). */
  drain: () => Promise<number>;
}

async function truncateAll(prisma: PrismaClient) {
  const rows: Array<{ tablename: string }> = await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

/** Boot the API against the test DB with a fresh demo company and a fixed clock. */
export async function setup(now = '2026-12-01T05:00:00.000Z'): Promise<Ctx> {
  const app = await createApp();
  await app.init();
  const prisma = app.get(PrismaService);
  await truncateAll(prisma);
  const seed = await seedMasters(prisma);
  const clock = app.get(Clock);
  clock.set(now);
  const tokens: Record<string, string> = {};
  const server = app.getHttpServer();
  for (const role of Object.keys(seed.users)) {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: seed.users[role] } });
    const r = await request(server).post('/auth/login').send({ login: u.email, password: seed.password });
    if (r.status !== 201) throw new Error(`login ${role}: ${r.status} ${JSON.stringify(r.body)}`);
    tokens[role] = r.body.token;
  }
  const bus = app.get(EventBus);
  const ctx: Ctx = {
    app, prisma, seed, tokens, clock, bus, engine: app.get(TaskEngine), gsp: app.get(GSP_ADAPTER), whatsapp: app.get(MESSAGING_ADAPTERS).whatsapp,
    as: (role) => ({
      get: (url) => request(server).get(url).set('Authorization', `Bearer ${tokens[role]}`),
      post: (url, body) => request(server).post(url).set('Authorization', `Bearer ${tokens[role]}`).send(body ?? {}),
      put: (url, body) => request(server).put(url).set('Authorization', `Bearer ${tokens[role]}`).send(body ?? {}),
    }),
    drain: () => bus.dispatchPending(),
  };
  return ctx;
}

export async function teardown(ctx: Ctx) {
  await ctx.app.close();
}

/** Assert a 2xx and return body, with a readable failure. */
export function ok(res: request.Response): any {
  if (res.status >= 300) throw new Error(`${res.status} ${(res as any).req?.method} ${(res as any).req?.path}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export const today = '2026-12-01';
