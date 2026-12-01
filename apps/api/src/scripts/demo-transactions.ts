/**
 * `pnpm --filter @mahisys/api demo` — resets the dev database, seeds the demo company and
 * runs real transactions through the API so every screen has live data (SPEC §15):
 * a dispatched order with IRN, an order in production, a challan out at Brixel Platers,
 * an NCR awaiting disposition, a breakdown, open approvals and overdue tasks.
 * All data is fictional sample data.
 */
import 'reflect-metadata';
import { execSync } from 'child_process';
import * as path from 'path';
import request from 'supertest';
import { seedMasters } from '@mahisys/db';
import { createApp } from '../main';
import { PrismaService } from '../common/prisma.service';
import { Clock } from '../common/clock';
import { EventBus } from '../modules/platform/events.service';
import { TaskEngine } from '../modules/platform/task-engine.service';

async function main() {
  execSync('npx prisma migrate reset --force --skip-seed --skip-generate', { cwd: path.join(__dirname, '../../../../packages/db'), stdio: 'inherit' });
  const app = await createApp();
  await app.init();
  const prisma = app.get(PrismaService);
  const clock = app.get(Clock);
  const bus = app.get(EventBus);
  const s = await seedMasters(prisma);
  const server = app.getHttpServer();
  const tokens: Record<string, string> = {};
  for (const role of Object.keys(s.users)) {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: s.users[role] } });
    tokens[role] = (await request(server).post('/auth/login').send({ login: u.email, password: s.password })).body.token;
  }
  const call = async (role: string, method: 'get' | 'post', url: string, body?: any) => {
    const r = await (request(server) as any)[method](url).set('Authorization', `Bearer ${tokens[role]}`).send(body ?? {});
    if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
    await bus.dispatchPending();
    return r.body;
  };
  const roleOf = (id: string) => Object.entries(s.users).find(([, u]) => u === id)![0];
  const approveAll = async (entityId: string) => {
    for (let i = 0; i < 5; i++) {
      const t = await prisma.task.findFirst({ where: { entity_id: entityId, type: 'approval', status: 'open' } });
      if (!t) return;
      await call(roleOf(t.owner_user_id!), 'post', `/tasks/${t.id}/approve`);
    }
  };
  const at = (day: string, hhmm = '10:30') => new Date(`${day}T${hhmm}:00+05:30`);
  const day = (d: string) => d;

  // ── Week of 23 Nov: buy steel, castings and bought-outs ──
  clock.set(at('2026-11-23'));
  const ind = await call('planner', 'post', '/purchase/indents', { plant_id: s.plantId, doc_date: '2026-11-23', required_by: '2026-11-27', lines: [{ item_id: s.items['EN8-110'], qty: 2000 }] });
  await approveAll(ind.id);
  const po = await call('purchase', 'post', '/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: '2026-11-23', lines: [{ item_id: s.items['EN8-110'], qty: 2000, rate_paise: '7100', due_date: '2026-11-27', indent_line_id: ind.lines[0].id }] });
  await approveAll(po.id);
  await call('purchase', 'post', `/purchase/orders/${po.id}/acknowledge`, { committed_date: '2026-11-26' });
  clock.set(at('2026-11-26', '09:15'));
  const gate = await call('security_gate', 'post', '/stores/gate-entries', { plant_id: s.plantId, doc_date: '2026-11-26', direction: 'in', vehicle_no: 'MH12AB1234', party_type: 'vendor', party_id: s.vendors.HALVORA, against_type: 'purchase_order', against_id: po.id, party_doc_no: 'HS/1182' });
  const grn = await call('storekeeper', 'post', '/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: '2026-11-26', gate_entry_id: gate.id, vendor_invoice_no: 'HS/1182', lines: [{ po_line_id: po.lines[0].id, item_id: s.items['EN8-110'], received_qty: 2000, heat_no: 'H-24-7781' }] });
  await call('quality_inspector', 'post', '/quality/inspections', { ref_type: 'grn_line', ref_id: grn.lines[0].id, doc_date: '2026-11-26', accepted_qty: 2000, rejected_qty: 0 });
  await call('accountant', 'post', '/purchase/bills', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, vendor_invoice_no: 'HS/1182', vendor_invoice_date: '2026-11-26', doc_date: '2026-11-26', lines: [{ grn_line_id: grn.lines[0].id, qty: 2000, rate_paise: '7100' }] });
  const bo = await call('planner', 'post', '/purchase/indents', { plant_id: s.plantId, doc_date: '2026-11-23', lines: [{ item_id: s.items['STUD-M16'], qty: 800 }, { item_id: s.items['BOX-80'], qty: 200 }] });
  const studPo = await prisma.purchase_order.findFirstOrThrow({ where: { source_id: bo.id }, include: { lines: true } });
  await call('storekeeper', 'post', '/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.ZENTIQ, doc_date: '2026-11-25', lines: studPo.lines.map((l) => ({ po_line_id: l.id, item_id: l.item_id, received_qty: Number(l.qty) })) });
  await call('storekeeper', 'post', '/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: '2026-11-25', lines: [{ item_id: s.items['GSK-80'], received_qty: 200, rate_paise: '9500' }] });
  // Quorra casting lot rejected → NCR-0193 awaiting disposition
  const cast = await call('storekeeper', 'post', '/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.QUORRA, doc_date: '2026-11-27', lines: [{ item_id: s.items['CAST-IC'], received_qty: 600, rate_paise: '42000', heat_no: 'Q-8812' }] });
  await call('quality_inspector', 'post', '/quality/inspections', { ref_type: 'grn_line', ref_id: cast.lines[0].id, doc_date: '2026-11-27', accepted_qty: 180, rejected_qty: 420, defect: 'Blow holes on flange face' });
  await call('accountant', 'post', '/purchase/bills', { plant_id: s.plantId, vendor_id: s.vendors.QUORRA, vendor_invoice_no: 'QC/3391', vendor_invoice_date: '2026-11-27', doc_date: '2026-11-27', acceptance_date: '2026-11-20', lines: [{ grn_line_id: cast.lines[0].id, qty: 180, rate_paise: '42000' }] });

  // ── SO-2284 Norvex: produced, plated at Brixel, dispatched with IRN ──
  clock.set(at('2026-11-23', '11:00'));
  const cs = await call('sales', 'post', '/sales/cost-sheets', { item_id: s.items['FA-80'], customer_id: s.customers.NORVEX, quantity: 100 });
  const q = await call('sales', 'post', '/sales/quotations', { plant_id: s.plantId, customer_id: s.customers.NORVEX, doc_date: '2026-11-23', payment_terms: '45 days', lines: [{ item_id: s.items['FA-80'], qty: 100, rate_paise: '160000', delivery_date: '2026-12-02', cost_sheet_id: cs.id }] });
  await call('sales', 'post', `/sales/quotations/${q.id}/send`);
  const cpo = await call('sales', 'post', '/sales/customer-pos', { customer_id: s.customers.NORVEX, quotation_id: q.id, po_no: 'NVX/PO/89', po_date: '2026-11-23', payment_terms: '45 days', lines: [{ item_id: s.items['FA-80'], qty: 100, rate_paise: '160000', gst_percent: 18, delivery_date: '2026-12-02' }] });
  const so = await call('sales', 'post', `/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId });
  const woFa = await prisma.work_order.findFirstOrThrow({ where: { sales_order_id: so.id, item_id: s.items['FA-80'] } });
  const woFb = await prisma.work_order.findFirstOrThrow({ where: { item_id: s.items['FB-80'] }, orderBy: { created_at: 'desc' } });
  await call('planner', 'post', `/production/work-orders/${woFb.id}/release`);
  await call('storekeeper', 'post', '/stores/issues', { work_order_id: woFb.id, doc_date: '2026-11-24', lines: [{ item_id: s.items['EN8-110'], qty: 651 }] });
  const cards = await prisma.job_card.findMany({ where: { work_order_id: woFb.id }, orderBy: { seq: 'asc' } });
  const run = async (jc: string, m: string, good: number, rej: number, start: Date, mins: number) => {
    clock.set(start);
    await call('operator', 'post', `/production/job-cards/${jc}/start`, { machine_id: s.machines[m] });
    await call('operator', 'post', '/production/entries', { job_card_id: jc, machine_id: s.machines[m], start_at: start.toISOString(), end_at: new Date(start.getTime() + mins * 60000).toISOString(), good_qty: good, reject_qty: rej, reject_reason: rej ? 'Bore oversize' : undefined });
  };
  await run(cards[0].id, 'BS-1', 100, 0, at('2026-11-24', '07:00'), 210);
  await run(cards[1].id, 'CNC-1', 98, 2, at('2026-11-25', '06:30'), 660);
  await run(cards[2].id, 'VMC-3', 98, 0, at('2026-11-26', '06:30'), 420);
  const ch = await prisma.jobwork_challan.findFirstOrThrow({ where: { job_card_id: cards[3].id }, include: { lines: true } });
  await call('purchase', 'post', `/jobwork/challans/${ch.id}/send`);
  clock.set(at('2026-11-28', '15:00'));
  await call('storekeeper', 'post', '/jobwork/receipts', { challan_line_id: ch.lines[0].id, doc_date: '2026-11-28', qty_received: 98 });
  await call('purchase_head', 'post', `/jobwork/challans/${ch.id}/close`);
  await call('accountant', 'post', '/jobwork/bills', { challan_id: ch.id, vendor_invoice_no: 'BP/221', doc_date: '2026-11-28', qty: 98 });
  await run(cards[4].id, 'QC-1', 98, 0, at('2026-11-28', '16:00'), 100);
  await call('quality_inspector', 'post', '/quality/inspections', { ref_type: 'work_order', ref_id: woFb.id, doc_date: '2026-11-28', accepted_qty: 98, rejected_qty: 0 });
  await call('planner', 'post', `/production/work-orders/${woFa.id}/release`);
  await call('storekeeper', 'post', '/stores/issues', { work_order_id: woFa.id, warehouse_id: s.warehouses.FG, doc_date: '2026-11-29', lines: [{ item_id: s.items['FB-80'], qty: 98 }] });
  await call('storekeeper', 'post', '/stores/issues', { work_order_id: woFa.id, doc_date: '2026-11-29', lines: [{ item_id: s.items['STUD-M16'], qty: 392 }, { item_id: s.items['GSK-80'], qty: 98 }, { item_id: s.items['BOX-80'], qty: 98 }] });
  const fa = await prisma.job_card.findFirstOrThrow({ where: { work_order_id: woFa.id } });
  clock.set(at('2026-11-30', '07:00'));
  await call('operator', 'post', `/production/job-cards/${fa.id}/start`, { machine_id: s.machines['QC-1'] });
  await call('operator', 'post', '/production/entries', { job_card_id: fa.id, machine_id: s.machines['QC-1'], start_at: at('2026-11-30', '07:00').toISOString(), end_at: at('2026-11-30', '12:00').toISOString(), good_qty: 98, complete: true });
  await call('quality_inspector', 'post', '/quality/inspections', { ref_type: 'work_order', ref_id: woFa.id, doc_date: '2026-11-30', accepted_qty: 98, rejected_qty: 0 });
  const soLine = (await prisma.sales_order_line.findFirstOrThrow({ where: { sales_order_id: so.id } })).id;
  await call('dispatch_clerk', 'post', '/dispatch/invoices', { sales_order_id: so.id, doc_date: '2026-11-30', lines: [{ sales_order_line_id: soLine, qty: 98 }], transport: { distance_km: 150, vehicle_no: 'MH14XY9087', transporter_name: 'Sahyadri Roadlines' } });

  // ── SO-2291 Tarkon: casting short, at risk; second order in production ──
  clock.set(at('2026-11-27', '12:00'));
  const cpo2 = await call('sales', 'post', '/sales/customer-pos', { customer_id: s.customers.TARKON, po_no: 'TT/PO/4410', po_date: '2026-11-27', lines: [{ item_id: s.items['IC-316'], qty: 60, rate_paise: '980000', gst_percent: 18, delivery_date: '2026-12-05' }, { item_id: s.items['GB-01'], qty: 200, rate_paise: '45000', gst_percent: 18, delivery_date: '2026-12-10' }] });
  const so2 = await call('sales', 'post', `/sales/customer-pos/${cpo2.id}/order`, { plant_id: s.plantId });
  await approveAll(so2.id);

  // ── RFQ for SS316 castings: three vendors invited, two have quoted ──
  clock.set(at('2026-11-30', '11:00'));
  const rfq = await call('purchase', 'post', '/purchase/rfqs', { deadline: '2026-12-04', vendor_ids: [s.vendors.QUORRA, s.vendors.HALVORA, s.vendors.MIVON], lines: [{ item_id: s.items['CAST-IC'], qty: 600 }] });
  await call('purchase', 'post', `/purchase/rfqs/${rfq.id}/quotes`, { vendor_id: s.vendors.QUORRA, item_id: s.items['CAST-IC'], rate_paise: '41000', lead_time_days: 21, freight_paise: '800000' });
  await call('purchase', 'post', `/purchase/rfqs/${rfq.id}/quotes`, { vendor_id: s.vendors.HALVORA, item_id: s.items['CAST-IC'], rate_paise: '43500', lead_time_days: 12, freight_paise: '0' });

  // ── Plan for the week: a second flange batch scheduled on the board (gives plan bars) ──
  clock.set(at('2026-11-30', '15:00'));
  const plan = await call('planner', 'post', '/production/work-orders', { plant_id: s.plantId, item_id: s.items['FB-80'], qty: 60 });
  await call('planner', 'post', `/production/work-orders/${plan.id}/release`);
  const pcards = await prisma.job_card.findMany({ where: { work_order_id: plan.id, is_outside: false }, orderBy: { seq: 'asc' } });
  const slots: Array<[number, string, string]> = [[0, 'BS-1', '2026-11-30T06:00'], [1, 'CNC-2', '2026-12-01T06:00'], [2, 'VMC-4', '2026-12-02T06:00']];
  for (const [k, m, t] of slots) await call('planner', 'post', '/planning/schedule', { job_card_id: pcards[k].id, machine_id: s.machines[m], start_at: new Date(`${t}:00+05:30`).toISOString() });

  // ── Today, 1 Dec: shop floor running, VMC-3 down, enquiry waiting ──
  clock.set(at('2026-12-01', '06:20'));
  await call('operator', 'post', '/production/downtime', { machine_id: s.machines['VMC-3'], reason_code: 'breakdown', start_at: at('2026-12-01', '06:20').toISOString(), note: 'Spindle overheating alarm' });
  await call('sales', 'post', '/sales/enquiries', { plant_id: s.plantId, customer_id: s.customers.NORVEX, doc_date: '2026-12-01', lines: [{ item_id: s.items['FA-80'], description: 'Flange assembly 80NB — Q1 schedule', qty: 1200, uom: 'NOS' }] });
  clock.set(at('2026-12-01', '10:30'));
  await app.get(TaskEngine).tick();
  await bus.dispatchPending();
  // eslint-disable-next-line no-console
  console.log(`Demo ready. Sign in as rahul@precision.example / ${s.password}. Clock at ${clock.now().toISOString()}.`);
  await app.close();
  void day;
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
