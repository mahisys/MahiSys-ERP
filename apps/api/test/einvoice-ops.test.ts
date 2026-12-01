/**
 * GST e-invoice acceptance (SPEC §10.5) with the mock GSP, plus planning board,
 * maintenance and stores checks.
 */
import { Ctx, ok, setup, teardown, today } from './helpers';

describe('e-invoice with mock GSP, planning board, maintenance, stores', () => {
  let c: Ctx;
  let soId: string;
  let soLineId: string;

  /** Put finished GB-01 on the FG shelf and book an order for it. */
  async function readyOrder(qty: number) {
    const s = c.seed;
    const grn = ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.QUORRA, doc_date: today, lines: [{ item_id: s.items['GB-01'], received_qty: qty, rate_paise: '30000' }] }));
    ok(await c.as('stores_head').post('/stores/transfers', { from_warehouse_id: s.warehouses.STORES, to_warehouse_id: s.warehouses.FG, item_id: s.items['GB-01'], lot_id: grn.lines[0].lot_id, qty, doc_date: today }));
    const cpo = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.NORVEX, po_no: `N-${Math.random()}`, po_date: today, lines: [{ item_id: s.items['GB-01'], qty, rate_paise: '45000', gst_percent: 18, delivery_date: '2026-12-15' }] }));
    const so = ok(await c.as('sales').post(`/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId }));
    await c.drain();
    return { soId: so.id as string, soLineId: so.lines[0].id as string };
  }

  beforeAll(async () => {
    c = await setup();
    ({ soId, soLineId } = await readyOrder(30));
  });
  afterAll(async () => teardown(c));

  it('invoice save returns IRN and QR in one action; print allowed', async () => {
    const r = ok(await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: soId, doc_date: today, lines: [{ sales_order_line_id: soLineId, qty: 10 }] }));
    expect(r.einvoice.status).toBe('generated');
    const inv = ok(await c.as('accountant').get(`/dispatch/invoices/${r.invoice.id}`));
    expect(inv.einvoice.irn).toHaveLength(64);
    expect(inv.einvoice.signed_qr).toBeTruthy();
    expect(inv.einvoice.ack_no).toBeTruthy();
  });

  it('invoice PDF: GST tax invoice with IRN, QR, HSN summary and amount in words', async () => {
    const inv = await c.prisma.invoice.findFirstOrThrow({ where: { doc_no: 'INV/26-27/01127' } });
    const { InvoicePrintService } = await import('../src/modules/print/invoice-print.service');
    const html = await c.app.get(InvoicePrintService).html(inv.id);
    const e = await c.prisma.einvoice.findUniqueOrThrow({ where: { doc_id: inv.id } });
    expect(html).toContain('Tax Invoice');
    expect(html).toContain(e.irn!);
    expect(html).toContain('<svg');
    expect(html).toContain('84834000'); // HSN
    expect(html).toContain('Rupees Five Thousand Three Hundred Ten Only'); // 10 × ₹450 + 18% = ₹5,310
    expect(html).not.toMatch(/\{\{/); // every merge field resolved
    const { chromiumPath } = await import('../src/modules/print/pdf.service');
    if (chromiumPath()) {
      const r = await c.as('dispatch_clerk').get(`/dispatch/invoices/${inv.id}/pdf?copy=duplicate`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
      expect((r.body as Buffer).length).toBeGreaterThan(10000);
    }
    expect((await c.as('operator').get(`/dispatch/invoices/${inv.id}/pdf`)).status).toBe(403);
  });

  it('GSP timeout leaves invoice pending (print blocked) and a retry succeeds without a duplicate IRN', async () => {
    const next = 'INV/26-27/01128';
    c.gsp.script.set(next, ['timeout']);
    const r = ok(await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: soId, doc_date: today, lines: [{ sales_order_line_id: soLineId, qty: 10 }] }));
    expect(r.invoice.doc_no).toBe(next);
    expect(r.einvoice.status).toBe('pending');
    expect(r.invoice.einvoice_status).toBe('pending');
    expect((await c.as('dispatch_clerk').get(`/dispatch/invoices/${r.invoice.id}/print`)).status).toBe(422);
    expect((await c.as('dispatch_clerk').get(`/dispatch/invoices/${r.invoice.id}/pdf`)).status).toBe(422);
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: r.invoice.id, type: 'invoice_without_irn', status: 'open' } })).toBe(1);
    c.clock.advanceMinutes(2);
    const before = c.gsp.calls.filter((x) => x.op === 'generateIrn').length;
    const { EinvoiceService } = await import('../src/modules/dispatch/einvoice.service');
    await c.app.get(EinvoiceService).retryPending();
    const e = await c.prisma.einvoice.findUniqueOrThrow({ where: { doc_id: r.invoice.id } });
    expect(e.status).toBe('generated');
    // Duplicate protection: the retry asked getIrnByDoc and did NOT call generateIrn again
    expect(c.gsp.calls.filter((x) => x.op === 'generateIrn').length).toBe(before);
    expect(c.gsp.calls.some((x) => x.op === 'getIrnByDoc')).toBe(true);
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: r.invoice.id, type: 'invoice_without_irn', status: 'open' } })).toBe(0);
    ok(await c.as('dispatch_clerk').get(`/dispatch/invoices/${r.invoice.id}/print`));
  });

  it('a rejected buyer GSTIN produces a task with the reason', async () => {
    const cust = await c.prisma.customer.findUniqueOrThrow({ where: { id: c.seed.customers.NORVEX } });
    c.gsp.inactiveGstins.add(cust.gstin!);
    const r = ok(await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: soId, doc_date: today, lines: [{ sales_order_line_id: soLineId, qty: 5 }] }));
    expect(r.einvoice.status).toBe('rejected');
    await c.drain();
    const t = await c.prisma.task.findFirstOrThrow({ where: { entity_id: r.invoice.id, type: 'fix_einvoice' } });
    expect(t.owner_role).toBe('accountant');
    expect(t.title).toContain('not active');
    c.gsp.inactiveGstins.clear();
  });

  it('cancellation within the window reverses ledger and stock; after the window it is refused', async () => {
    const inv1 = await c.prisma.invoice.findFirstOrThrow({ where: { doc_no: 'INV/26-27/01127' } });
    const vouchersBefore = await c.prisma.voucher.count({ where: { source_id: inv1.id } });
    ok(await c.as('accounts_head').post(`/dispatch/invoices/${inv1.id}/cancel`, { reason_code: '2', remark: 'Wrong rate' }));
    expect((await c.prisma.einvoice.findUniqueOrThrow({ where: { doc_id: inv1.id } })).status).toBe('cancelled');
    expect(await c.prisma.voucher.count({ where: { source_id: inv1.id, status: 'reversed' } })).toBe(vouchersBefore);
    // After 24 h, cancellation is refused
    const inv2 = await c.prisma.invoice.findFirstOrThrow({ where: { doc_no: 'INV/26-27/01128' } });
    c.clock.advanceMinutes(25 * 60);
    const r = await c.as('accounts_head').post(`/dispatch/invoices/${inv2.id}/cancel`, { reason_code: '2', remark: 'Late' });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('cancel_window_closed');
    const tb = ok(await c.as('accounts_head').get('/accounts/trial-balance?from=2026-04-01&to=2026-12-31'));
    expect(tb.balanced).toBe(true);
    const invs = ok(await c.as('accounts_head').get('/accounts/invariants'));
    expect(invs.inventory.ok && invs.receivable.ok).toBe(true);
  });

  it('GST return data: GSTR-1 lists IRN invoices with HSN summary; GSTR-3B working nets ITC', async () => {
    const g1 = ok(await c.as('accountant').get('/gst/gstr1?from=2026-12-01&to=2026-12-31'));
    expect(g1.b2b.length).toBeGreaterThan(0);
    expect(g1.b2b.some((x: any) => x.irn)).toBe(true);
    expect(g1.hsn[0].hsn).toBe('84834000');
    const g3 = ok(await c.as('accountant').get('/gst/gstr3b?from=2026-12-01&to=2026-12-31'));
    expect(BigInt(g3.outward_taxable.taxable_paise)).toBeGreaterThan(0n);
  });

  it('sales return: credit note with goods to QC hold gets an IRN (CRN), adjusts the invoice and keeps the ledger in step', async () => {
    const inv = await c.prisma.invoice.findFirstOrThrow({ where: { doc_no: 'INV/26-27/01128' }, include: { lines: true } });
    const r = ok(await c.as('accountant').post('/finance/credit-notes', { invoice_id: inv.id, doc_date: today, reason: 'Damaged in transit', return_to: 'qc_hold', lines: [{ invoice_line_id: inv.lines[0].id, qty: 2 }] }));
    expect(r.credit_note.doc_type).toBe('CRN');
    expect(r.credit_note.doc_no).toBe('CRN/26-27/00001');
    expect(r.einvoice.status).toBe('generated');
    const after = await c.prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(after.received_paise).toBe(BigInt(r.credit_note.total_paise));
    expect((await c.as('accountant').post('/finance/credit-notes', { invoice_id: inv.id, doc_date: today, reason: 'again', return_to: 'qc_hold', lines: [{ invoice_line_id: inv.lines[0].id, qty: 9 }] })).status).toBe(422);
    const src = ok(await c.as('accountant').get(`/finance/credit-notes/source/${inv.id}`));
    expect(src.lines[0]).toEqual(expect.objectContaining({ qty: 10, credited_qty: 2, returnable_qty: 8 }));
    expect(src.credit_notes[0].reason).toBe('Damaged in transit');
    const list = ok(await c.as('accountant').get(`/dispatch/invoices?filter=${encodeURIComponent(JSON.stringify({ doc_type: 'CRN' }))}`));
    expect(list.data.every((x: any) => x.doc_type === 'CRN')).toBe(true);
    const invs = ok(await c.as('accounts_head').get('/accounts/invariants'));
    expect(invs.inventory.ok && invs.receivable.ok).toBe(true);
  });

  it('dispatch quantity cannot exceed QC-released finished stock', async () => {
    const r = await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: soId, doc_date: today, lines: [{ sales_order_line_id: soLineId, qty: 50 }] });
    expect(r.status).toBe(422);
  });

  it('planning board prevents double-booking; breakdown alerts maintenance (critical) and closes on attend', async () => {
    const s = c.seed;
    const wo = ok(await c.as('planner').post('/production/work-orders', { plant_id: s.plantId, item_id: s.items['FB-80'], qty: 20 }));
    ok(await c.as('planner').post(`/production/work-orders/${wo.id}/release`));
    const cards = await c.prisma.job_card.findMany({ where: { work_order_id: wo.id }, orderBy: { seq: 'asc' } });
    const start = '2026-12-04T04:00:00.000Z';
    ok(await c.as('planner').post('/planning/schedule', { job_card_id: cards[1].id, machine_id: s.machines['CNC-2'], start_at: start }));
    const clash = await c.as('planner').post('/planning/schedule', { job_card_id: cards[2].id, machine_id: s.machines['CNC-2'], start_at: '2026-12-04T04:30:00.000Z' });
    expect(clash.status).toBe(422);
    expect(clash.body.error).toBe('double_booked');
    const board = ok(await c.as('planner').get(`/planning/board?plant_id=${s.plantId}&from=2026-12-01T00:00:00Z&to=2026-12-10T00:00:00Z`));
    expect(board.slots).toHaveLength(1);

    ok(await c.as('operator').post('/production/downtime', { machine_id: s.machines['CNC-2'], reason_code: 'breakdown', start_at: c.clock.now().toISOString(), note: 'Spindle noise' }));
    await c.drain();
    const ticket = await c.prisma.breakdown_ticket.findFirstOrThrow({ where: { machine_id: s.machines['CNC-2'] } });
    const t = await c.prisma.task.findFirstOrThrow({ where: { entity_id: ticket.id, type: 'attend_breakdown' } });
    expect(t.priority).toBe('critical');
    expect(t.owner_user_id).toBe(s.users.maintenance_technician);
    expect((await c.prisma.machine.findUniqueOrThrow({ where: { id: s.machines['CNC-2'] } })).status).toBe('down');
    // Not attended in 15 min → escalates to Maintenance Head
    c.clock.advanceMinutes(16);
    await c.engine.tick();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: t.id } })).escalation_level).toBe(1);
    ok(await c.as('maintenance_technician').post(`/maintenance/breakdowns/${ticket.id}/attend`));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('done');
    expect((await c.as('maintenance_technician').post(`/maintenance/breakdowns/${ticket.id}/close`, { cause: '' })).status).toBe(422);
    ok(await c.as('maintenance_technician').post(`/maintenance/breakdowns/${ticket.id}/close`, { cause: 'Bearing replaced' }));
    expect((await c.prisma.machine.findUniqueOrThrow({ where: { id: s.machines['CNC-2'] } })).status).toBe('running');
  });

  it('negative stock is impossible; cycle count variance posts an adjustment; cache matches ledger', async () => {
    const s = c.seed;
    const r = await c.as('stores_head').post('/stores/transfers', { from_warehouse_id: s.warehouses.STORES, to_warehouse_id: s.warehouses.FG, item_id: s.items['GSK-80'], qty: 1, doc_date: today });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('insufficient_stock');
    ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['GSK-80'], received_qty: 40, rate_paise: '9500' }] }));
    const cc = ok(await c.as('storekeeper').post('/stores/cycle-counts', { warehouse_id: s.warehouses.STORES, doc_date: today, item_ids: [s.items['GSK-80']] }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: cc.id, type: 'cycle_count', status: 'open' } })).toBe(1);
    ok(await c.as('storekeeper').post(`/stores/cycle-counts/${cc.id}/count`, { counts: [{ line_id: cc.lines[0].id, counted_qty: 38 }] }));
    ok(await c.as('stores_head').post(`/stores/cycle-counts/${cc.id}/approve`));
    const { StockService } = await import('../src/modules/stores/stock.service');
    const stock = c.app.get(StockService);
    expect(await stock.onHand(c.prisma, s.items['GSK-80'], s.warehouses.STORES)).toBe(38);
    expect(await stock.cacheMatchesLedger(s.companyId)).toBe(true);
    await stock.rebuildCache(s.companyId);
    expect(await stock.cacheMatchesLedger(s.companyId)).toBe(true);
    const inv = ok(await c.as('accounts_head').get('/accounts/invariants'));
    expect(inv.inventory.ok).toBe(true);
  });

  it('daily jobs run: PM due slot + task, compliance reminders, invariants ok', async () => {
    const { runDailyJobs } = await import('../src/daily-jobs');
    c.clock.set('2026-12-04T00:30:00.000Z'); // GSTR-1 due 11 Dec → 7 days left; PM due 4 Dec
    const out: any = await runDailyJobs(c.app);
    const r = out[c.seed.companyId];
    expect(r.invariants_ok).toBe(true);
    expect(r.pm).toBe(1);
    expect(r.statutory).toBeGreaterThanOrEqual(1);
    await c.drain();
    expect(await c.prisma.task.count({ where: { type: 'preventive_maintenance', status: 'open' } })).toBe(1);
    expect(await c.prisma.task.count({ where: { type: 'compliance_due', status: 'open' } })).toBeGreaterThanOrEqual(1);
    expect(await c.prisma.schedule_slot.count({ where: { kind: 'pm' } })).toBe(1);
    expect(c.whatsapp.sent.some((m) => m.template === 'morning_digest' && m.to === '9000000001')).toBe(true);
  });

  it('calibration record moves the due date; failed calibration blocks use', async () => {
    const ht = await c.prisma.instrument.findFirstOrThrow({ where: { code: 'HT-01' } });
    expect((await c.as('quality_head').post(`/quality/instruments/${ht.id}/calibrations`, { calibrated_on: '2026-12-01', next_due: '2026-11-01', result: 'pass' })).status).toBe(422);
    ok(await c.as('quality_head').post(`/quality/instruments/${ht.id}/calibrations`, { calibrated_on: '2026-12-01', next_due: '2027-06-01', result: 'pass' }));
    expect((await c.prisma.instrument.findUniqueOrThrow({ where: { id: ht.id } })).calibration_due.toISOString().slice(0, 10)).toBe('2027-06-01');
    ok(await c.as('quality_head').post(`/quality/instruments/${ht.id}/calibrations`, { calibrated_on: '2026-12-02', next_due: '2027-06-02', result: 'fail' }));
    expect((await c.prisma.instrument.findUniqueOrThrow({ where: { id: ht.id } })).status).toBe('out_of_service');
  });

  it('UI support: names in lists, default sorts, me with company/plants, users, lot-wise stock, OEE when down, CSV beyond 500', async () => {
    const pos = ok(await c.as('accountant').get('/dispatch/invoices'));
    expect(pos.data[0].customer_name).toBe('Norvex Pumps');
    expect((await c.as('security_gate').get('/stores/gate-entries')).status).toBe(200);
    expect((await c.as('maintenance_head').get('/maintenance/breakdowns')).status).toBe(200);
    const me = ok(await c.as('planner').get('/auth/me'));
    expect(me.company.name).toBe('Precision Components Pvt Ltd');
    expect(me.plants.map((p: any) => p.code)).toContain('CHAKAN');
    const users = ok(await c.as('planner').get('/admin/users?role=storekeeper'));
    expect(users[0].name).toBe('Ganesh More');
    const lots = ok(await c.as('stores_head').get('/stores/stock/lots?q=GB-01'));
    expect(lots.data[0].lot_no).toBeTruthy();
    expect(typeof lots.data[0].age_days).toBe('number');
    expect((await c.as('plant_head').get(`/production/oee/${c.seed.machines['CNC-2']}?date=2026-12-01`)).status).toBe(200);
    expect((await c.as('accountant').get('/dispatch/invoices?pageSize=5000')).body.pageSize).toBe(500);
    expect((await c.as('accountant').get('/dispatch/invoices?pageSize=5000&format=csv')).status).toBe(200);
  });

  it('machine gateway: down reading opens a breakdown ticket; running closes downtime; hour meter feeds PM', async () => {
    process.env.MACHINE_GATEWAY_TOKEN = 'gw-token';
    const st = (await import('supertest')).default(c.app.getHttpServer());
    expect((await st.post('/integrations/machine-events?token=bad').send({ readings: [] })).status).toBe(403);
    const at = c.clock.now().toISOString();
    const r = await st.post('/integrations/machine-events?token=gw-token').send({ readings: [{ machineCode: 'Grinder-1', at, status: 'down', runHours: 1520.5 }] });
    expect(r.body.applied).toBe(1);
    await c.drain();
    const m = await c.prisma.machine.findUniqueOrThrow({ where: { id: c.seed.machines['Grinder-1'] } });
    expect(m.status).toBe('down');
    expect(Number(m.run_hours)).toBe(1520.5);
    expect(await c.prisma.breakdown_ticket.count({ where: { machine_id: m.id } })).toBe(1);
    await st.post('/integrations/machine-events?token=gw-token').send({ readings: [{ machineCode: 'Grinder-1', at, status: 'running' }] });
    expect(await c.prisma.downtime_entry.count({ where: { machine_id: m.id, end_at: null } })).toBe(0);
  });

  it('portal users see only their own records', async () => {
    const { AuthService } = await import('../src/modules/platform/auth.service');
    const u = await c.prisma.user.create({ data: { company_id: c.seed.companyId, name: 'Norvex buyer', email: 'buyer@norvex.example', password_hash: await AuthService.hash('portal123'), realm: 'customer', party_id: c.seed.customers.NORVEX } });
    void u;
    const st = (await import('supertest')).default(c.app.getHttpServer());
    const login = await st.post('/auth/login').send({ login: 'buyer@norvex.example', password: 'portal123' });
    const tok = login.body.token;
    const orders = await st.get('/portal/orders').set('Authorization', `Bearer ${tok}`);
    expect(orders.status).toBe(200);
    expect(orders.body.every((o: any) => o.customer_id === c.seed.customers.NORVEX)).toBe(true);
    expect((await st.get('/sales/orders').set('Authorization', `Bearer ${tok}`)).status).toBe(403);
    const stmt = await st.get('/portal/statement').set('Authorization', `Bearer ${tok}`);
    expect(stmt.body.rows.length).toBeGreaterThan(0);
    expect(stmt.body.closing_paise).toBe(stmt.body.rows[stmt.body.rows.length - 1].balance_paise);
    const cmp = await st.post('/portal/complaints').set('Authorization', `Bearer ${tok}`).send({ description: 'Paint peeling on 3 gear blanks' });
    expect(cmp.status).toBe(201);
    expect(cmp.body.customer_id).toBe(c.seed.customers.NORVEX);
    expect((await st.get('/portal/vendor-summary').set('Authorization', `Bearer ${tok}`)).status).toBe(422);
  });
});
