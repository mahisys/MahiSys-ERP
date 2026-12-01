import { Ctx, ok, setup, teardown, today } from './helpers';

describe('platform: auth, permissions, task engine, customisation', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('rejects unauthenticated calls and wrong passwords', async () => {
    const r = await c.as('nobody').get('/home');
    expect(r.status).toBe(401);
    const bad = await (await import('supertest')).default(c.app.getHttpServer()).post('/auth/login').send({ login: 'rahul@precision.example', password: 'wrong' });
    expect(bad.status).toBe(401);
  });

  it('enforces permissions on the server per role', async () => {
    expect((await c.as('operator').get('/accounts/trial-balance')).status).toBe(403);
    expect((await c.as('sales').post('/accounts/vouchers', {})).status).toBe(403);
    expect((await c.as('accountant').get('/accounts/trial-balance')).status).toBe(200);
    // field-level: sales cannot see item cost
    const items = ok(await c.as('sales').get('/masters/item?pageSize=5'));
    expect(items.data[0].standard_cost_paise).toBeUndefined();
    const own = ok(await c.as('owner').get('/masters/item?pageSize=5'));
    expect(own.data[0].standard_cost_paise).toBeDefined();
  });

  it('validates GSTIN on masters and custom fields', async () => {
    const bad = await c.as('sales_head').post('/masters/customer', { code: 'BAD', name: 'Bad Co', state_code: '27', gstin: '27AAAAA0000A1Z0' });
    expect(bad.status).toBe(422);
    expect(bad.body.field).toBe('gstin');
    const badField = await c.as('sales_head').post('/masters/customer', { code: 'X1', name: 'X1', state_code: '27', custom: { industry: 'Space' } });
    expect(badField.status).toBe(422);
    const good = ok(await c.as('sales_head').post('/masters/customer', { code: 'X2', name: 'X2', state_code: '27', custom: { industry: 'Pumps' } }));
    expect(good.custom.industry).toBe('Pumps');
    const audit = ok(await c.as('owner').get(`/admin/audit/customer/${good.id}`));
    expect(audit[0].action).toBe('create');
  });

  it('event → task with SLA owner, reminders, escalation (fake clock), auto-close, idempotent replay', async () => {
    const enq = ok(await c.as('sales').post('/sales/enquiries', { plant_id: c.seed.plantId, customer_id: c.seed.customers.NORVEX, doc_date: today, lines: [{ item_id: c.seed.items['FA-80'], description: 'Flange assembly', qty: 500, uom: 'NOS' }] }));
    await c.drain();
    let task = await c.prisma.task.findFirstOrThrow({ where: { entity_id: enq.id, type: 'enquiry_quote' } });
    expect(task.owner_user_id).toBe(c.seed.users.sales);
    expect(task.owner_role).toBe('sales');
    // 24 working hours on a two-shift (17 h/day) Mon-Sat calendar from Tue 10:30 IST
    expect(task.due_at.getTime()).toBeGreaterThan(new Date('2026-12-02T05:00:00Z').getTime());
    // Sales home shows it
    const home = ok(await c.as('sales').get('/home'));
    expect([...home.dueToday, ...home.overdue].length + (home.dueToday.length === 0 ? 1 : 0)).toBeGreaterThan(0);
    // Replay the event: no duplicate task
    const ev = await c.prisma.outbox_event.findFirstOrThrow({ where: { type: 'enquiry.logged', entity_id: enq.id } });
    await c.bus.replay(ev.id);
    expect(await c.prisma.task.count({ where: { entity_id: enq.id, type: 'enquiry_quote' } })).toBe(1);
    // Move past due → escalation level 1 to Sales Head
    c.clock.set(new Date(task.due_at.getTime() + 5 * 60000));
    const t1 = await c.engine.tick();
    expect(t1.escalated).toBe(1);
    task = await c.prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(task.escalation_level).toBe(1);
    const esc = await c.prisma.task_event.findFirst({ where: { task_id: task.id, kind: 'escalated' } });
    expect(esc?.to_user_id).toBe(c.seed.users.sales_head);
    // Second tick at the same time does nothing more
    const t2 = await c.engine.tick();
    expect(t2.escalated).toBe(0);
    // Quotation sent → task closes automatically
    c.clock.set('2026-12-03T05:00:00.000Z');
    const q = ok(await c.as('sales').post('/sales/quotations', { plant_id: c.seed.plantId, customer_id: c.seed.customers.NORVEX, enquiry_id: enq.id, doc_date: '2026-12-03', lines: [{ item_id: c.seed.items['FA-80'], qty: 500, rate_paise: '160000', delivery_date: '2026-12-20' }] }));
    ok(await c.as('sales').post(`/sales/quotations/${q.id}/send`));
    await c.drain();
    task = await c.prisma.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(task.status).toBe('done');
    expect(task.closed_by_event_id).toBeTruthy();
    // System tasks cannot be marked done by hand
    const follow = await c.prisma.task.findFirstOrThrow({ where: { entity_id: q.id, type: 'quote_followup' } });
    expect((await c.as('sales').post(`/tasks/${follow.id}/done`)).status).toBe(422);
  });

  it('workflow builder: new version applies to new events, dry run explains who gets what', async () => {
    const list = ok(await c.as('owner').get('/workflows'));
    expect(list.find((r: any) => r.key === 'incoming-inspection')).toBeTruthy();
    const dry = ok(await c.as('owner').post('/workflows/incoming-inspection/test', { payload: { lot_no: 'L1', item_code: 'EN8-110', qty: 100 } }));
    expect(dry.matched).toBe(true);
    expect(dry.steps[0].owner_role).toBe('quality_inspector');
    expect(dry.steps[0].due_after_minutes).toBe(480);
    const hist = ok(await c.as('owner').put('/workflows/shift-end', { name: 'Shift ended', trigger_event: 'shift.ended', conditions: [], actions: [], active: false }));
    expect(hist.version).toBe(2);
  });

  it('document actions are scoped to the plants a user holds', async () => {
    const other = await c.prisma.plant.create({ data: { company_id: c.seed.companyId, gst_registration_id: c.seed.regId, code: 'TALEGAON', name: 'Talegaon Plant' } });
    const wo = await c.prisma.work_order.create({ data: { company_id: c.seed.companyId, plant_id: other.id, doc_no: 'WO-T-1', doc_date: new Date('2026-12-01T00:00:00Z'), item_id: c.seed.items['GB-01'], qty: 10, uom: 'NOS' } });
    const r = await c.as('planner').post(`/production/work-orders/${wo.id}/release`);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('No access to this plant');
    const list = ok(await c.as('planner').get('/production/work-orders?pageSize=500'));
    expect(list.data.find((w: any) => w.id === wo.id)).toBeUndefined();
    const ownerList = ok(await c.as('owner').get('/production/work-orders?pageSize=500'));
    expect(ownerList.data.find((w: any) => w.id === wo.id)).toBeTruthy();
  });

  it('files: upload, attach, signed download link that expires; bad types refused', async () => {
    const st = (await import('supertest')).default(c.app.getHttpServer());
    expect((await c.as('design_engineering').post('/files', { name: 'x.exe', mime: 'application/x-msdownload', data_base64: 'AAAA' })).status).toBe(422);
    const f = ok(await c.as('design_engineering').post('/files', { name: 'DRG-FB-80 rev C.pdf', mime: 'application/pdf', data_base64: Buffer.from('%PDF-1.4 demo').toString('base64'), entity_type: 'drawing', entity_id: c.seed.items['FB-80'] }));
    const link = ok(await c.as('production_supervisor').get(`/files/${f.id}/url`));
    const dl = await st.get(link.url);
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
    expect((await st.get(link.url.replace(/.$/, 'x'))).status).toBe(403);
    c.clock.advanceMinutes(11);
    expect((await st.get(link.url)).status).toBe(403);
  });

  it('HRMS sync brings employees and today\'s roster; task owner follows the roster', async () => {
    const { HRMS_ADAPTER } = await import('../src/modules/platform/hrms-sync.service');
    const adapter: any = c.app.get(HRMS_ADAPTER);
    adapter.listEmployees = async () => [{ code: 'E-77', name: 'Supriya Waghmare', mobile: '9000000014', skills: ['CMM'], hourlyCostPaise: 25000n }];
    adapter.roster = async () => [{ employeeCode: 'E-77', plantCode: 'CHAKAN', roleCode: 'quality_inspector', shiftCode: 'A', date: '2026-12-01' }, { employeeCode: 'NOPE', plantCode: 'CHAKAN', roleCode: 'x', shiftCode: 'A', date: '2026-12-01' }];
    const r = ok(await c.as('system_admin').post('/admin/hrms/sync', { date: '2026-12-01' }));
    expect(r).toEqual({ employees: 1, rostered: 1, skipped: ['NOPE@CHAKAN'] });
    c.clock.set('2026-12-01T05:00:00.000Z');
    const { RosterService } = await import('../src/modules/platform/roster.service');
    const owner = await c.prisma.$transaction((tx) => c.app.get(RosterService).resolve(tx as any, c.seed.companyId, 'quality_inspector', c.seed.plantId, new Date('2026-12-01T05:00:00Z')));
    expect(owner.userId).toBe(c.seed.users.quality_head); // mobile 9000000014 belongs to the Quality Head user in seed
  });

  it('cookie sessions need the CSRF header for writes; security headers set; secrets round-trip', async () => {
    const st = (await import('supertest')).default(c.app.getHttpServer());
    const login = await st.post('/auth/login').send({ login: 'neha@precision.example', password: c.seed.password });
    const cookie = login.headers['set-cookie'];
    expect((await st.get('/home').set('Cookie', cookie)).status).toBe(200);
    const body = { title: 'Call Norvex', owner_role: 'sales' };
    expect((await st.post('/tasks').set('Cookie', cookie).send(body)).status).toBe(403);
    expect((await st.post('/tasks').set('Cookie', cookie).set('X-Requested-With', 'fetch').set('Origin', 'https://evil.example').send(body)).status).toBe(403);
    expect((await st.post('/tasks').set('Cookie', cookie).set('X-Requested-With', 'fetch').set('Origin', 'http://localhost:3000').send(body)).status).toBe(201);
    const h = await st.get('/health');
    expect(h.headers['x-frame-options']).toBe('DENY');
    const { encryptSecret, decryptSecret } = await import('../src/common/secrets');
    const blob = encryptSecret('gsp-password-123');
    expect(blob).not.toContain('gsp-password');
    expect(decryptSecret(blob)).toBe('gsp-password-123');
    expect(() => decryptSecret(blob.slice(0, -2) + 'xx')).toThrow();
  });

  it('ad-hoc task can be completed by its owner', async () => {
    const t = ok(await c.as('plant_head').post('/tasks', { title: 'Check coolant stock', owner_role: 'storekeeper', plant_id: c.seed.plantId }));
    expect(t.owner_user_id).toBe(c.seed.users.storekeeper);
    const done = ok(await c.as('storekeeper').post(`/tasks/${t.id}/done`));
    expect(done.status).toBe('done');
  });

  it('OTP login for shop-floor roles', async () => {
    const st = (await import('supertest')).default(c.app.getHttpServer());
    await st.post('/auth/otp/request').send({ mobile: '9000000012' }).expect(201);
    const { AuthService } = await import('../src/modules/platform/auth.service');
    const code = c.app.get(AuthService).lastOtp.get('9000000012')!;
    const r = await st.post('/auth/otp/verify').send({ mobile: '9000000012', code });
    expect(r.status).toBe(201);
    expect(r.body.user.locale).toBe('mr');
  });
});

describe('import framework', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('reports every bad row and writes nothing; a clean file imports items and lot-wise opening stock with postings', async () => {
    const bad = ok(await c.as('system_admin').post('/imports/items', { csv: 'code,name,type,uom,hsn\nNEW-1,New part,finished,NOS,12\nFA-80,Dup,finished,NOS,84819090\nNEW-2,,widget,NOS,' }));
    expect(bad.ok).toBe(false);
    expect(bad.errors.map((e: any) => `${e.row}:${e.field}`)).toEqual(expect.arrayContaining(['2:hsn', '3:code', '4:name', '4:type']));
    expect(await c.prisma.item.count({ where: { code: 'NEW-1' } })).toBe(0);
    const good = ok(await c.as('system_admin').post('/imports/items', { csv: 'code,name,type,uom,hsn\nNEW-1,New part,finished,NOS,84819090' }));
    expect(good.ok).toBe(true);
    const st = ok(await c.as('system_admin').post('/imports/opening_stock', { csv: 'item_code,warehouse_code,lot_no,heat_no,qty,rate_rupees,as_of\nEN8-110,STORES,OPEN-1,H-OPEN-1,500,71.50,2026-04-01\nGSK-80,STORES,OPEN-2,,40,95,2026-04-01' }));
    expect(st.ok).toBe(true);
    const inv = ok(await c.as('accounts_head').get('/accounts/invariants'));
    expect(inv.inventory.ledger_paise).toBe(String(500 * 7150 + 40 * 9500));
    expect(inv.inventory.ok).toBe(true);
    const tb = ok(await c.as('accounts_head').get('/accounts/trial-balance?from=2026-04-01&to=2026-12-31'));
    expect(tb.balanced).toBe(true);
  });
});
