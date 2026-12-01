import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { EventBus } from './modules/platform/events.service';
import { TaskEngine } from './modules/platform/task-engine.service';
import { EinvoiceService } from './modules/dispatch/einvoice.service';
import { runDailyJobs } from './daily-jobs';

/**
 * Background loop (SPEC §6.2, §10.2, §14): deliver outbox events, run task timers
 * (reminders/escalations reconciler), retry pending IRNs. Runs inline with the API in dev
 * and single-server installs; set RUN_WORKER_INLINE=false and run `node dist/worker.js` to split.
 * ASSUMPTION: a DB-polling loop replaces BullMQ in v1 (see docs/DECISIONS.md).
 */
export function startWorker(app: INestApplication | INestApplicationContext, intervalMs = 2000) {
  const bus = app.get(EventBus);
  const engine = app.get(TaskEngine);
  const einvoice = app.get(EinvoiceService);
  let busy = false;
  let lastTick = 0;
  let lastDaily = '';
  const loop = async () => {
    if (busy) return;
    busy = true;
    try {
      await bus.dispatchPending();
      if (Date.now() - lastTick > 60000) {
        lastTick = Date.now();
        await engine.tick();
        await einvoice.retryPending();
        // Daily jobs once per IST day, after 05:30 IST (before shift A).
        const ist = new Date(Date.now() + 330 * 60000);
        const day = ist.toISOString().slice(0, 10);
        if (day !== lastDaily && ist.getUTCHours() * 60 + ist.getUTCMinutes() >= 330) {
          lastDaily = day;
          await runDailyJobs(app);
        }
      }
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error(JSON.stringify({ level: 'error', msg: 'worker', error: e?.message }));
    } finally {
      busy = false;
    }
  };
  const h = setInterval(loop, intervalMs);
  return () => clearInterval(h);
}

if (require.main === module) {
  (async () => {
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('./app.module');
    const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    startWorker(ctx);
  })();
}
