import { INestApplicationContext } from '@nestjs/common';
import { PrismaService } from './common/prisma.service';
import { runAsSystem } from './common/context';
import { FinanceService } from './modules/finance/finance.service';
import { MaintenanceService } from './modules/maintenance/maintenance.service';
import { ReportsService } from './modules/accounts/reports.service';
import { StockService } from './modules/stores/stock.service';
import { NotificationService } from './modules/platform/notification.service';
import { EventBus } from './modules/platform/events.service';
import { Clock } from './common/clock';
import { ReportService } from './modules/reports/report.service';
import { RosterService } from './modules/platform/roster.service';
import { DashboardService } from './modules/dashboard/dashboard.service';
import { formatINR } from '@mahisys/domain';

/**
 * Once-a-day jobs per company (SPEC §6.5, §8.12, §8.10, §9.2, §14): MSME and customer payment
 * reminders, PM due, statutory calendar reminders, digest flush, nightly consistency checks.
 * Returns a summary so the run can be logged / tested.
 */
export async function runDailyJobs(app: INestApplicationContext) {
  const prisma = app.get(PrismaService);
  const clock = app.get(Clock);
  const bus = app.get(EventBus);
  const out: Record<string, unknown> = {};
  for (const company of await prisma.company.findMany()) {
    await runAsSystem(company.id, async () => {
      const dues = await prisma.tx((tx) => app.get(FinanceService).dailyDues(tx, company.id));
      const pm = await prisma.tx((tx) => app.get(MaintenanceService).generatePmDue(tx, company.id));
      // Statutory calendar and licences: reminders at 30, 15, 7 days (SPEC §8.14)
      const today = new Date(clock.now().toISOString().slice(0, 10) + 'T00:00:00Z');
      let statutory = 0;
      await prisma.tx(async (tx) => {
        const items = await tx.statutory_calendar_item.findMany({ where: { company_id: company.id, status: 'open' } });
        const lic = await tx.licence.findMany({ where: { company_id: company.id } });
        for (const x of [...items.map((i) => ({ id: i.id, kind: 'statutory_calendar_item', name: i.name, due: i.due_date, owner: i.owner_role })), ...lic.map((l) => ({ id: l.id, kind: 'licence', name: l.name, due: l.expiry_date, owner: l.owner_role }))]) {
          const days = Math.round((x.due.getTime() - today.getTime()) / 86400000);
          if ([30, 15, 7].includes(days)) {
            await bus.emit(tx, { type: 'compliance.due', companyId: company.id, entityType: x.kind, entityId: x.id, payload: { name: x.name, days_left: days, owner_role: x.owner } });
            statutory++;
          }
        }
      });
      await prisma.tx((tx) => app.get(NotificationService).flushDigest(tx, company.id));
      // Morning digest to the Owner on WhatsApp (SPEC §8.15): money, delivery, exceptions by impact.
      await prisma.tx((tx) => app.get(DashboardService).refresh(tx, company.id));
      const dash = await app.get(DashboardService).get(company.id, '');
      const m: any = dash.metrics;
      const summary = [
        `Order book ${formatINR(BigInt(m.order_book?.paise ?? 0), { compact: true })} (${m.order_book?.open_orders ?? 0} orders, ${m.order_book?.at_risk ?? 0} at risk)`,
        `Receivables overdue ${formatINR(BigInt(m.receivables_overdue?.paise ?? 0), { compact: true })} (${m.receivables_overdue?.invoices ?? 0} invoices)`,
        `Approvals pending ${m.pending_approvals?.count ?? 0}; machines down ${m.machines?.down ?? 0}`,
        ...dash.attention.slice(0, 4).map((t: any) => `• ${t.title}`),
      ].join('\n');
      await prisma.tx(async (tx) => {
        for (const uid of await app.get(RosterService).usersInRole(tx, company.id, 'owner', null)) {
          await app.get(NotificationService).notify(tx, { companyId: company.id, userId: uid, channels: ['whatsapp'], template: 'morning_digest', params: { title: 'Good morning', lines: summary }, critical: true, dedupeKey: `digest:owner:${clock.now().toISOString().slice(0, 10)}` });
        }
      });
      // Scheduled reports (SPEC §5): summary to each role holder on WhatsApp / email.
      let reports = 0;
      for (const def of await prisma.report_definition.findMany({ where: { company_id: company.id, NOT: { schedule: { equals: null as any } } } })) {
        const sch = def.schedule as any;
        if (!sch?.to_roles) continue;
        const r = await app.get(ReportService).run(company.id, def.config as any);
        const lines = r.rows.slice(0, 10).map((row: any) => Object.values(row).join(' · ')).join('\n');
        await prisma.tx(async (tx) => {
          for (const role of sch.to_roles) for (const uid of await app.get(RosterService).usersInRole(tx, company.id, role, null)) {
            await app.get(NotificationService).notify(tx, { companyId: company.id, userId: uid, channels: [sch.channel], template: 'scheduled_report', params: { title: def.name, rows: String(r.rows.length), lines }, critical: true, dedupeKey: `report:${def.id}:${clock.now().toISOString().slice(0, 10)}` });
          }
        });
        reports++;
      }
      const invariants = await app.get(ReportsService).invariants(company.id);
      const stockCache = await app.get(StockService).cacheMatchesLedger(company.id);
      if (!stockCache) await app.get(StockService).rebuildCache(company.id);
      if (!invariants.ok) {
        // eslint-disable-next-line no-console
        console.error(JSON.stringify({ level: 'error', msg: 'accounting invariants failed', company: company.id, invariants }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
      }
      out[company.id] = { dues, pm, statutory, reports, invariants_ok: invariants.ok, stock_cache_ok: stockCache };
    });
  }
  return out;
}
