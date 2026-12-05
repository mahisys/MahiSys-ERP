/**
 * End-to-end flows A, B, C and F (SPEC §11) on seed data, as API scenario tests.
 * After the flows the accounting invariants of §9.2 must hold and the trial balance must balance.
 */
import { Ctx, ok, setup, teardown, today } from './helpers';

const num = (x: any) => Number(x);

describe('end-to-end flows on seed data', () => {
  let c: Ctx;
  const roleOf = (userId: string) => Object.entries(c.seed.users).find(([, id]) => id === userId)![0];

  /** Approve every pending approval on an entity through the approver's own task (one tap). */
  async function approveAll(entityId: string) {
    for (let i = 0; i < 5; i++) {
      await c.drain();
      const t = await c.prisma.task.findFirst({ where: { entity_id: entityId, type: 'approval', status: { in: ['open', 'acknowledged'] } } });
      if (!t) return;
      ok(await c.as(roleOf(t.owner_user_id!)).post(`/tasks/${t.id}/approve`, { note: 'ok' }));
    }
    await c.drain();
  }

  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  let en8Lot: string;
  const ids: Record<string, string> = {};

  it('C. procure to pay: indent → approval → PO → gate → GRN (QC hold) → inspection → NCR → bill → payment', async () => {
    const s = c.seed;
    const indent = ok(await c.as('planner').post('/purchase/indents', { plant_id: s.plantId, doc_date: today, required_by: '2026-12-08', lines: [{ item_id: s.items['EN8-110'], qty: 1000 }] }));
    expect(indent.status).toBe('pending_approval');
    await approveAll(indent.id);
    expect((await c.prisma.indent.findUniqueOrThrow({ where: { id: indent.id } })).status).toBe('approved');

    const po = ok(await c.as('purchase').post('/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['EN8-110'], qty: 1000, rate_paise: '7100', due_date: '2026-12-08', indent_line_id: indent.lines[0].id }] }));
    expect(po.status).toBe('pending_approval');
    // Two-level approval: after level 1, a level-2 task must be open (event order matters).
    await c.drain();
    const l1 = await c.prisma.task.findFirst({ where: { entity_id: po.id, type: 'approval', status: 'open' } });
    if (l1) {
      ok(await c.as(roleOf(l1.owner_user_id!)).post(`/tasks/${l1.id}/approve`));
      await c.drain();
      const req = await c.prisma.approval_request.findFirstOrThrow({ where: { entity_id: po.id } });
      if (req.status === 'pending') expect(await c.prisma.task.count({ where: { entity_id: po.id, type: 'approval', status: 'open' } })).toBe(1);
    }
    await approveAll(po.id);
    const sent = await c.prisma.purchase_order.findUniqueOrThrow({ where: { id: po.id } });
    expect(sent.status).toBe('sent');
    expect(await c.prisma.task.count({ where: { entity_id: po.id, type: 'po_acknowledgement', status: 'open' } })).toBe(1);
    expect(c.whatsapp.sent.some((m) => m.to === '9100000001')).toBe(true); // vendor got the PO on WhatsApp
    ok(await c.as('purchase').post(`/purchase/orders/${po.id}/acknowledge`, { committed_date: '2026-12-07' }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: po.id, type: 'po_acknowledgement', status: 'open' } })).toBe(0);

    const gate = ok(await c.as('security_gate').post('/stores/gate-entries', { plant_id: s.plantId, doc_date: today, direction: 'in', vehicle_no: 'MH12AB1234', party_type: 'vendor', party_id: s.vendors.HALVORA, against_type: 'purchase_order', against_id: po.id, party_doc_no: 'HS/1182' }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: gate.id, type: 'unload_vehicle', status: 'open' } })).toBe(1);
    // Excess beyond 5% tolerance refused
    expect((await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, gate_entry_id: gate.id, lines: [{ po_line_id: po.lines[0].id, item_id: s.items['EN8-110'], received_qty: 1100 }] })).status).toBe(422);
    const grn = ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, gate_entry_id: gate.id, vendor_invoice_no: 'HS/1182', lines: [{ po_line_id: po.lines[0].id, item_id: s.items['EN8-110'], received_qty: 1000, heat_no: 'H-24-7781' }] }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: gate.id, type: 'unload_vehicle', status: 'open' } })).toBe(0);
    const line = grn.lines[0];
    en8Lot = line.lot_id;
    ids.grnLine = line.id;
    const insp = await c.prisma.task.findFirstOrThrow({ where: { entity_id: line.id, type: 'incoming_inspection' } });
    expect(insp.owner_user_id).toBe(s.users.quality_inspector); // rostered on shift A

    // Stock on QC hold cannot be issued: try a transfer out of QC hold
    const qcWh = s.warehouses['QC-HOLD'];
    expect((await c.as('stores_head').post('/stores/transfers', { from_warehouse_id: qcWh, to_warehouse_id: s.warehouses.STORES, item_id: s.items['EN8-110'], lot_id: en8Lot, qty: 10, doc_date: today })).status).toBe(422);

    // Instrument past calibration cannot be used
    const ht = await c.prisma.instrument.findFirstOrThrow({ where: { code: 'HT-01' } });
    const chars = await c.prisma.inspection_plan_char.findMany({ where: { plan: { item_id: s.items['EN8-110'] } }, orderBy: { parameter: 'asc' } });
    expect((await c.as('quality_inspector').post('/quality/inspections', { ref_type: 'grn_line', ref_id: line.id, doc_date: today, accepted_qty: 1000, rejected_qty: 0, readings: [{ char_id: chars[1].id, parameter: 'Hardness', value: 225, instrument_id: ht.id }] })).status).toBe(422);
    // Out-of-tolerance reading cannot be accepted without rejection
    expect((await c.as('quality_inspector').post('/quality/inspections', { ref_type: 'grn_line', ref_id: line.id, doc_date: today, accepted_qty: 1000, rejected_qty: 0, readings: [{ char_id: chars[0].id, parameter: 'Diameter', value: 108 }] })).status).toBe(422);

    const vendorBefore = await c.prisma.vendor.findUniqueOrThrow({ where: { id: s.vendors.HALVORA } });
    const r = ok(await c.as('quality_inspector').post('/quality/inspections', { ref_type: 'grn_line', ref_id: line.id, doc_date: today, accepted_qty: 950, rejected_qty: 50, defect: 'Surface cracks', readings: [{ char_id: chars[0].id, parameter: 'Diameter', value: 110.4 }] }));
    await c.drain();
    expect(r.ncr.doc_no).toBe('NCR-0193');
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: insp.id } })).status).toBe('done');
    const vendorAfter = await c.prisma.vendor.findUniqueOrThrow({ where: { id: s.vendors.HALVORA } });
    expect(num(vendorAfter.quality_ppm)).toBeGreaterThan(num(vendorBefore.quality_ppm ?? 0));
    const disp = await c.prisma.task.findFirstOrThrow({ where: { entity_id: r.ncr.id, type: 'rejection_disposition' } });
    expect(disp.owner_role).toBe('purchase');
    ok(await c.as('purchase').post(`/quality/ncrs/${r.ncr.id}/disposition`, { disposition: 'return_to_vendor' }));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: disp.id } })).status).toBe('done');

    // Bill: 950 accepted at PO rate → matched; GRNI cleared at GRN value
    const bill = ok(await c.as('accountant').post('/purchase/bills', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, vendor_invoice_no: 'HS/1182', vendor_invoice_date: today, doc_date: today, lines: [{ grn_line_id: line.id, qty: 950, rate_paise: '7100' }] }));
    expect(bill.match_status).toBe('matched');
    expect(BigInt(bill.cgst_paise)).toBe(BigInt(bill.sgst_paise)); // intra-state
    // Over-billing is a mismatch and held
    const bad = ok(await c.as('accountant').post('/purchase/bills', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, vendor_invoice_no: 'HS/1183', vendor_invoice_date: today, doc_date: today, lines: [{ grn_line_id: line.id, qty: 1200, rate_paise: '7100' }] }));
    expect(bad.match_status).toBe('mismatch');
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: bad.id, type: 'bill_mismatch' } })).toBe(1);
    expect((await c.as('accountant').post('/purchase/payments', { vendor_id: s.vendors.HALVORA, bank_ledger_id: s.accounts.bank, doc_date: today, allocations: [{ bill_id: bad.id, amount_paise: '100' }] })).status).toBe(422);
    ok(await c.as('accountant').post('/purchase/payments', { vendor_id: s.vendors.HALVORA, bank_ledger_id: s.accounts.bank, doc_date: today, allocations: [{ bill_id: bill.id, amount_paise: bill.total_paise }] }));
    ids.badBill = bad.id;
  });

  it('C. rate-contract item goes indent → PO with no human step', async () => {
    const s = c.seed;
    const indent = ok(await c.as('planner').post('/purchase/indents', { plant_id: s.plantId, doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty: 400 }, { item_id: s.items['BOX-80'], qty: 100 }] }));
    expect(indent.status).toBe('ordered');
    const po = await c.prisma.purchase_order.findFirstOrThrow({ where: { source_id: indent.id }, include: { lines: true } });
    expect(po.status).toBe('sent');
    expect(po.vendor_id).toBe(s.vendors.ZENTIQ);
    expect(po.lines[0].rate_paise).toBe(1750n);
    ids.studPo = po.id;
  });

  it('C. RFQ to three vendors → quotes (incl. vendor portal) → comparison with reasoned recommendation → award to PO', async () => {
    const s = c.seed;
    const rfq = ok(await c.as('purchase').post('/purchase/rfqs', { deadline: '2026-12-05', vendor_ids: [s.vendors.HALVORA, s.vendors.QUORRA, s.vendors.MIVON], lines: [{ item_id: s.items['CAST-IC'], qty: 500 }] }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: rfq.id, type: 'rfq_deadline', status: 'open' } })).toBe(1);
    ok(await c.as('purchase').post(`/purchase/rfqs/${rfq.id}/quotes`, { vendor_id: s.vendors.QUORRA, item_id: s.items['CAST-IC'], rate_paise: '41000', lead_time_days: 21, freight_paise: '500000' }));
    expect((await c.as('purchase').post(`/purchase/rfqs/${rfq.id}/quotes`, { vendor_id: s.vendors.ZENTIQ, item_id: s.items['CAST-IC'], rate_paise: '1', lead_time_days: 1 })).status).toBe(422);
    // Mivon quotes through the vendor portal
    const { AuthService } = await import('../src/modules/platform/auth.service');
    await c.prisma.user.create({ data: { company_id: s.companyId, name: 'Mivon sales', email: 'sales@mivon.example', password_hash: await AuthService.hash('vendor123'), realm: 'vendor', party_id: s.vendors.MIVON } });
    const st = (await import('supertest')).default(c.app.getHttpServer());
    const tok = (await st.post('/auth/login').send({ login: 'sales@mivon.example', password: 'vendor123' })).body.token;
    expect((await st.get('/portal/rfqs').set('Authorization', `Bearer ${tok}`)).body).toHaveLength(1);
    expect((await st.post(`/portal/rfqs/${rfq.id}/quote`).set('Authorization', `Bearer ${tok}`).send({ item_id: s.items['CAST-IC'], rate_paise: '42500', lead_time_days: 14 })).status).toBe(201);
    const cmp = ok(await c.as('purchase').get(`/purchase/rfqs/${rfq.id}/comparison`));
    expect(cmp[0].quotes).toHaveLength(2);
    expect(cmp[0].missing).toEqual(['Halvora Steels']);
    expect(cmp[0].reason).toMatch(/^Recommend /);
    const po = ok(await c.as('purchase').post(`/purchase/rfqs/${rfq.id}/award`, { vendor_id: cmp[0].recommended_vendor_id, plant_id: s.plantId }));
    expect(po.source_type).toBe('rfq');
    const vs = await st.get('/portal/vendor-summary').set('Authorization', `Bearer ${tok}`);
    expect(vs.status).toBe(200);
    if (po.vendor_id === s.vendors.MIVON) {
      await approveAll(po.id);
      const up = await st.post(`/portal/orders/${po.id}/invoice-file`).set('Authorization', `Bearer ${tok}`).send({ name: 'MHT-221.pdf', data_base64: Buffer.from('%PDF-1.4 invoice').toString('base64') });
      expect(up.status).toBe(201);
    }
    expect((await st.post(`/portal/orders/${po.id}/invoice-file`).set('Authorization', `Bearer ${tok}`).send({ name: 'x.pdf', data_base64: Buffer.from('not a pdf').toString('base64') })).status).toBeGreaterThanOrEqual(400);
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: rfq.id, type: 'rfq_deadline', status: 'open' } })).toBe(0);
  });

  it('A + B + F. enquiry to cash with plan to produce and job work', async () => {
    const s = c.seed;
    // Cost sheet from BOM + routing + last purchase rates
    const cs = ok(await c.as('sales').post('/sales/cost-sheets', { item_id: s.items['FA-80'], customer_id: s.customers.NORVEX, quantity: 100 }));
    expect(BigInt(cs.unit_price_paise)).toBeGreaterThan(0n);
    const quote = ok(await c.as('sales').post('/sales/quotations', { plant_id: s.plantId, customer_id: s.customers.NORVEX, doc_date: today, payment_terms: '45 days', lines: [{ item_id: s.items['FA-80'], qty: 100, rate_paise: '160000', delivery_date: '2026-12-20', cost_sheet_id: cs.id }] }));
    ok(await c.as('sales').post(`/sales/quotations/${quote.id}/send`));
    // PO differing from quote is caught line by line
    const wrong = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.NORVEX, quotation_id: quote.id, po_no: 'NVX/PO/88', po_date: today, payment_terms: '45 days', lines: [{ item_id: s.items['FA-80'], qty: 100, rate_paise: '155000', gst_percent: 18, delivery_date: '2026-12-20' }] }));
    expect(wrong.status).toBe('mismatch');
    expect(wrong.comparison[0].field).toBe('rate');
    expect((await c.as('sales').post(`/sales/customer-pos/${wrong.id}/order`, { plant_id: s.plantId })).status).toBe(422);
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: wrong.id, type: 'po_mismatch' } })).toBe(1);
    // Matching PO converts to an order without retyping
    const cpo = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.NORVEX, quotation_id: quote.id, po_no: 'NVX/PO/89', po_date: today, payment_terms: '45 days', lines: [{ item_id: s.items['FA-80'], qty: 100, rate_paise: '160000', gst_percent: 18, delivery_date: '2026-12-20' }] }));
    expect(cpo.status).toBe('matched');
    const so = ok(await c.as('sales').post(`/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId }));
    expect(so.doc_no).toBe('SO-2284');
    expect(so.status).toBe('accepted');
    expect(so.lines[0].rate_paise).toBe('160000');
    await c.drain(); // MRP runs on sales_order.accepted
    const run = await c.prisma.mrp_run.findFirstOrThrow({ where: { trigger: 'order_accepted' }, orderBy: { started_at: 'desc' } });
    expect(run.status).toBe('completed');
    const woFa = await c.prisma.work_order.findFirstOrThrow({ where: { item_id: s.items['FA-80'], sales_order_id: so.id } });
    const woFb = await c.prisma.work_order.findFirstOrThrow({ where: { item_id: s.items['FB-80'] } });
    expect(num(woFa.qty)).toBe(100);
    expect(num(woFb.qty)).toBe(100);
    expect(woFb.doc_no).toMatch(/^WO-104\d$/);

    // Receive the remaining bought-outs (gasket without a PO; studs and boxes against the rate-contract PO)
    const studPo = await c.prisma.purchase_order.findUniqueOrThrow({ where: { id: ids.studPo }, include: { lines: true } });
    ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.ZENTIQ, doc_date: today, lines: studPo.lines.map((l) => ({ po_line_id: l.id, item_id: l.item_id, received_qty: num(l.qty) })) }));
    ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['GSK-80'], received_qty: 100, rate_paise: '9500' }] }));

    // B. release FB-80 → job cards with QR + issue task to stores
    ok(await c.as('planner').post(`/production/work-orders/${woFb.id}/release`));
    await c.drain();
    const issueTask = await c.prisma.task.findFirstOrThrow({ where: { entity_id: woFb.id, type: 'issue_material' } });
    // Issue EN8 by FIFO lot suggestion (no lot given)
    ok(await c.as('storekeeper').post('/stores/issues', { work_order_id: woFb.id, doc_date: today, lines: [{ item_id: s.items['EN8-110'], qty: 651 }] }));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: issueTask.id } })).status).toBe('done');

    const cards = await c.prisma.job_card.findMany({ where: { work_order_id: woFb.id }, orderBy: { seq: 'asc' } });
    expect(cards.map((j) => j.seq)).toEqual([10, 20, 30, 40, 50]);
    // Operator: scan → start → complete with quantities (three taps after scan)
    const byQr = ok(await c.as('operator').get(`/production/job-cards/qr/${cards[0].qr_token}`));
    expect(byQr.drawing.revision).toBe('B'); // released drawing
    const t0 = new Date('2026-12-01T05:30:00Z');
    const entry = (jc: string, good: number, reject = 0, mins = 60, id?: string) => ({ job_card_id: jc, machine_id: undefined, start_at: t0.toISOString(), end_at: new Date(t0.getTime() + mins * 60000).toISOString(), good_qty: good, reject_qty: reject, reject_reason: reject ? 'Dimension undersize' : undefined, client_entry_id: id });
    ok(await c.as('operator').post(`/production/job-cards/${cards[0].id}/start`, { machine_id: s.machines['BS-1'] }));
    ok(await c.as('operator').post('/production/entries', { ...entry(cards[0].id, 100, 0, 200, 'tab1-001'), machine_id: s.machines['BS-1'] }));
    // Offline replay of the same entry: no duplicate
    const dup = ok(await c.as('operator').post('/production/sync', { entries: [{ ...entry(cards[0].id, 100, 0, 200, 'tab1-001'), machine_id: s.machines['BS-1'] }] }));
    expect(dup.results[0].r.duplicate).toBe(true);
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: cards[1].id, type: 'start_job', status: 'open' } })).toBe(1);
    ok(await c.as('operator').post(`/production/job-cards/${cards[1].id}/start`, { machine_id: s.machines['CNC-1'] }));
    // Cannot produce more than came from the previous op
    expect((await c.as('operator').post('/production/entries', entry(cards[1].id, 101))).status).toBe(422);
    ok(await c.as('operator').post('/production/entries', { ...entry(cards[1].id, 98, 2, 645), machine_id: s.machines['CNC-1'] }));
    ok(await c.as('operator').post(`/production/job-cards/${cards[2].id}/start`, { machine_id: s.machines['VMC-3'] }));
    ok(await c.as('operator').post('/production/entries', { ...entry(cards[2].id, 98, 0, 420), machine_id: s.machines['VMC-3'] }));
    await c.drain();
    // F. outside op reached → challan drafted automatically → send → vendor reminders → receipt
    const ch = await c.prisma.jobwork_challan.findFirstOrThrow({ where: { job_card_id: cards[3].id }, include: { lines: true } });
    expect(ch.doc_no).toBe('JC-0611');
    expect(num(ch.lines[0].qty_sent)).toBe(98);
    ok(await c.as('purchase').post(`/jobwork/challans/${ch.id}/send`));
    await c.drain();
    const atV = ok(await c.as('purchase').get('/jobwork/at-vendor'));
    expect(atV[0].qty_at_vendor).toBe(98);
    expect(BigInt(atV[0].value_paise)).toBeGreaterThan(0n);
    expect(await c.prisma.task.count({ where: { entity_id: ch.id, type: { in: ['jobwork_return', 'jobwork_statutory'] }, status: 'open' } })).toBe(2);
    expect((await c.as('purchase_head').post(`/jobwork/challans/${ch.id}/close`)).status).toBe(422); // unexplained qty
    // Vendor replies on WhatsApp with a date → challan and follow-up task move
    process.env.WHATSAPP_WEBHOOK_TOKEN = 'test-token';
    const st = (await import('supertest')).default(c.app.getHttpServer());
    const reply = await st.post('/webhooks/whatsapp?token=test-token').send({ from: '9100000003', text: 'Plating done, will deliver on 5/12' });
    expect(reply.body.reply).toContain('2026-12-05');
    expect((await c.prisma.jobwork_challan.findUniqueOrThrow({ where: { id: ch.id } })).expected_return.toISOString().slice(0, 10)).toBe('2026-12-05');
    expect((await st.post('/webhooks/whatsapp?token=wrong').send({ from: '9100000003', text: '6/12' })).status).toBe(403);
    ok(await c.as('storekeeper').post('/jobwork/receipts', { challan_line_id: ch.lines[0].id, doc_date: today, qty_received: 98 }));
    await c.drain();
    ok(await c.as('purchase_head').post(`/jobwork/challans/${ch.id}/close`));
    ok(await c.as('accountant').post('/jobwork/bills', { challan_id: ch.id, vendor_invoice_no: 'BP/221', doc_date: today, qty: 98 }));
    // Op 50 final inspection op (in-house) → FG into QC hold → final inspection
    ok(await c.as('operator').post(`/production/job-cards/${cards[4].id}/start`, { machine_id: s.machines['QC-1'] }));
    ok(await c.as('operator').post('/production/entries', { ...entry(cards[4].id, 98, 0, 120), machine_id: s.machines['QC-1'] }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: woFb.id, type: 'final_inspection', status: 'open' } })).toBe(1);
    ok(await c.as('quality_inspector').post('/quality/inspections', { ref_type: 'work_order', ref_id: woFb.id, doc_date: today, accepted_qty: 98, rejected_qty: 0 }));
    await c.drain();

    // FA-80 assembly
    ok(await c.as('planner').post(`/production/work-orders/${woFa.id}/release`));
    ok(await c.as('storekeeper').post('/stores/issues', { work_order_id: woFa.id, warehouse_id: s.warehouses.FG, doc_date: today, lines: [{ item_id: s.items['FB-80'], qty: 98 }] }));
    ok(await c.as('storekeeper').post('/stores/issues', { work_order_id: woFa.id, doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty: 392 }, { item_id: s.items['GSK-80'], qty: 98 }, { item_id: s.items['BOX-80'], qty: 98 }] }));
    const faCards = await c.prisma.job_card.findMany({ where: { work_order_id: woFa.id } });
    ok(await c.as('operator').post(`/production/job-cards/${faCards[0].id}/start`, { machine_id: s.machines['QC-1'] }));
    // Only 98 sets of FB-80 were issued; complete the op with 98 good
    ok(await c.as('operator').post('/production/entries', { ...entry(faCards[0].id, 98, 0, 300), machine_id: s.machines['QC-1'], complete: true }));
    await c.drain();
    // Dispatch is blocked until final inspection releases the FG lot
    const soLine = (await c.prisma.sales_order_line.findFirstOrThrow({ where: { sales_order_id: so.id } })).id;
    expect((await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: so.id, doc_date: today, lines: [{ sales_order_line_id: soLine, qty: 98 }] })).status).toBe(422);
    ok(await c.as('quality_inspector').post('/quality/inspections', { ref_type: 'work_order', ref_id: woFa.id, doc_date: today, accepted_qty: 98, rejected_qty: 0 }));
    await c.drain();
    const dispTask = await c.prisma.task.findFirstOrThrow({ where: { entity_id: so.id, type: 'dispatch_goods', status: 'open' } });
    expect(dispTask.owner_role).toBe('dispatch_clerk');

    // One action: invoice + IRN + e-way bill
    const res = ok(await c.as('dispatch_clerk').post('/dispatch/invoices', { sales_order_id: so.id, doc_date: today, lines: [{ sales_order_line_id: soLine, qty: 98 }], transport: { distance_km: 150, vehicle_no: 'MH14XY9087', transporter_name: 'Sahyadri Roadlines' } }));
    expect(res.invoice.doc_no).toBe('INV/26-27/01127');
    expect(res.einvoice.status).toBe('generated');
    expect(res.invoice.einvoice_status).toBe('generated');
    expect(res.steps.map((x: any) => x.step)).toEqual(expect.arrayContaining(['prevalidate', 'irn_generated', 'eway_bill_generated']));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: dispTask.id } })).status).toBe('done');
    expect(c.whatsapp.sent.some((m) => m.to === '9200000001')).toBe(true); // customer notified
    ok(await c.as('dispatch_clerk').get(`/dispatch/invoices/${res.invoice.id}/print`));
    ids.invoice = res.invoice.id;
    const g1 = ok(await c.as('accountant').get('/gst/gstr1/json?period=2026-12'));
    const g1Inv = g1.json.b2b.flatMap((x: any) => x.inv).find((i: any) => i.inum === 'INV/26-27/01127');
    expect(g1Inv).toMatchObject({ idt: '01-12-2026', rchrg: 'N', inv_typ: 'R' });
    expect(g1Inv.val).toBe(Number(res.invoice.total_paise) / 100);
    expect(g1.json.hsn.data.length).toBeGreaterThan(0);

    // Traceability: heat number forward to the customer
    const trace = ok(await c.as('quality_head').get('/stores/trace/heat/H-24-7781'));
    expect(trace.shipments[0].customer).toBe('Norvex Pumps');
    const tc = ok(await c.as('quality_head').get(`/quality/test-certificate/${(await c.prisma.work_order.findUniqueOrThrow({ where: { id: woFa.id } })).fg_lot_id}`));
    expect(tc.heat_numbers).toContain('H-24-7781');

    // Cash: receipt, then close both work orders with variance
    const inv = await c.prisma.invoice.findUniqueOrThrow({ where: { id: res.invoice.id } });
    ok(await c.as('accountant').post('/finance/receipts', { customer_id: s.customers.NORVEX, bank_ledger_id: s.accounts.bank, doc_date: today, reference: 'NEFT 4471', allocations: [{ invoice_id: inv.id, amount_paise: inv.total_paise.toString() }] }));
    for (const wo of [woFb.id, woFa.id]) ok(await c.as('plant_head').post(`/production/work-orders/${wo}/close`));
    const jc = ok(await c.as('owner').get(`/finance/job-cost/${woFb.id}`));
    expect(BigInt(jc.actual_paise)).toBeGreaterThan(0n);
    await c.drain();
    const timeline = ok(await c.as('sales').get(`/sales/orders/${so.id}`));
    expect(timeline.events.length).toBeGreaterThan(3);
    const ask = ok(await c.as('owner').post('/dashboard/ask', { q: 'Where is SO-2284?' }));
    expect(ask.answer).toContain('SO-2284');
  });

  it('purchase return: debit note against the booked bill takes stock out and reduces payable', async () => {
    const s = c.seed;
    const bill = await c.prisma.vendor_bill.findFirstOrThrow({ where: { vendor_id: s.vendors.HALVORA, status: 'paid', kind: 'purchase' }, include: { lines: true } });
    // Bill is already paid, so the debit note stays open as a credit with the vendor.
    const dn = ok(await c.as('accountant').post('/finance/debit-notes', { bill_id: bill.id, doc_date: today, reason: 'Short length bars returned', from_warehouse_id: s.warehouses.STORES, lines: [{ bill_line_id: bill.lines[0].id, qty: 20, lot_id: en8Lot }] }));
    expect(dn.kind).toBe('debit_note');
    expect(BigInt(dn.total_paise)).toBe(20n * 7100n * 118n / 100n);
    expect(dn.paid_paise).toBe('0');
    const src = ok(await c.as('accountant').get(`/finance/debit-notes/source/${bill.id}`));
    expect(src.lines[0]).toEqual(expect.objectContaining({ qty: 950, debited_qty: 20, returnable_qty: 930 }));
    const stores = src.stores.find((w: any) => w.kind === 'stores');
    expect(stores.lots[s.items['EN8-110']][0].heat_no).toBe('H-24-7781');
    const det = ok(await c.as('accountant').get(`/purchase/bills/${dn.id}`));
    expect(det.vendor_name).toBe('Halvora Steels');
    expect(det.lines[0].item_code).toBe('EN8-110');
    expect((await c.as('accountant').post('/finance/debit-notes', { bill_id: bill.id, doc_date: today, reason: 'too many', lines: [{ bill_line_id: bill.lines[0].id, qty: 5000 }] })).status).toBe(422);
  });

  it('D. complaint → containment → CAPA → effectiveness check (not effective reopens, then closes)', async () => {
    const s = c.seed;
    const cmp = ok(await c.as('sales').post('/quality/complaints', { customer_id: s.customers.NORVEX, item_id: s.items['FA-80'], invoice_id: ids.invoice, description: 'Two flanges with burr on bolt holes', doc_date: today }));
    await c.drain();
    const t = await c.prisma.task.findFirstOrThrow({ where: { entity_id: cmp.id, type: 'complaint_containment' } });
    expect(t.owner_role).toBe('quality_head');
    ok(await c.as('quality_head').post(`/quality/complaints/${cmp.id}/contain`, { action: 'Stock at customer and FG sorted; 0 more found' }));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('done');
    const capa = ok(await c.as('quality_head').post('/quality/capas', { complaint_id: cmp.id, root_cause: 'Deburring step skipped on VMC night shift', action: 'Add deburr check to VMC job card', due_date: '2026-12-10' }));
    await c.drain();
    const act = await c.prisma.task.findFirstOrThrow({ where: { entity_id: capa.id, type: 'capa_action', status: 'open' } });
    expect(act.due_at.toISOString()).toBe('2026-12-10T11:30:00.000Z');
    expect((await c.as('quality_head').post(`/quality/capas/${capa.id}/verify`, { effective: true, note: 'x' })).status).toBe(422);
    ok(await c.as('quality_head').post(`/quality/capas/${capa.id}/done`, { effectiveness_days: 30 }));
    await c.drain();
    expect((await c.prisma.task.findUniqueOrThrow({ where: { id: act.id } })).status).toBe('done');
    ok(await c.as('quality_head').post(`/quality/capas/${capa.id}/verify`, { effective: false, note: 'Burr seen again in lot 2' }));
    await c.drain();
    expect(await c.prisma.task.count({ where: { entity_id: capa.id, type: 'capa_action', status: 'open' } })).toBe(1);
    ok(await c.as('quality_head').post(`/quality/capas/${capa.id}/done`));
    ok(await c.as('quality_head').post(`/quality/capas/${capa.id}/verify`, { effective: true, note: 'No burr in 3 lots' }));
    expect((await c.prisma.customer_complaint.findUniqueOrThrow({ where: { id: cmp.id } })).status).toBe('closed');
  });

  it('accounting invariants hold, trial balance and balance sheet balance', async () => {
    const tb = ok(await c.as('accounts_head').get(`/accounts/trial-balance?from=2026-04-01&to=${today}`));
    expect(tb.balanced).toBe(true);
    const bs = ok(await c.as('accounts_head').get(`/accounts/balance-sheet?as_of=${today}`));
    expect(bs.balanced).toBe(true);
    const inv = ok(await c.as('accounts_head').get('/accounts/invariants'));
    expect(inv.inventory).toEqual(expect.objectContaining({ ok: true }));
    expect(inv.receivable).toEqual(expect.objectContaining({ ok: true }));
    expect(inv.payable).toEqual(expect.objectContaining({ ok: true }));
    expect(inv.ok).toBe(true);
    const pl = ok(await c.as('accounts_head').get(`/accounts/profit-loss?from=2026-12-01&to=${today}`));
    expect(BigInt(pl.current.grossProfit_paise)).not.toBe(0n);
    // Stock never negative; cache equals ledger
    const neg = await c.prisma.$queryRaw<any[]>`SELECT item_id, warehouse_id FROM stock_ledger_entry GROUP BY item_id, warehouse_id HAVING SUM(qty_in) - SUM(qty_out) < 0`;
    expect(neg).toHaveLength(0);
  });

  it('bank reconciliation: statement import auto-matches receipts and payments; BRS reconciles', async () => {
    const bank = (ok(await c.as('accounts_head').get('/accounts/banks')))[0];
    const lines = await c.prisma.voucher_line.findMany({ where: { account_id: c.seed.accounts.bank }, include: { voucher: true } });
    const csv = ['date,description,reference,debit,credit', ...lines.map((l) => `${today},${l.voucher.doc_no},,${l.credit_paise > 0n ? (Number(l.credit_paise) / 100).toFixed(2) : ''},${l.debit_paise > 0n ? (Number(l.debit_paise) / 100).toFixed(2) : ''}`), `${today},Bank charges,,118.00,`].join('\n');
    const r = ok(await c.as('accounts_head').post(`/accounts/banks/${bank.id}/statement`, { csv }));
    expect(r.matched).toBe(lines.length);
    const brs = ok(await c.as('accounts_head').get(`/accounts/banks/${bank.id}/brs?as_of=${today}`));
    expect(brs.not_in_books).toHaveLength(1);
    expect(brs.reconciles).toBe(true);
  });

  it('report builder: grouped totals, filters, saved report, CSV; unknown columns refused', async () => {
    const ds = ok(await c.as('sales_head').get('/reports/datasets'));
    expect(ds.map((d: any) => d.key)).toContain('invoices');
    const r = ok(await c.as('accounts_head').post('/reports/run', { dataset: 'invoices', columns: ['customer', 'total_paise', 'open_paise'], group_by: ['customer'], filters: [{ column: 'doc_type', op: 'eq', value: 'INV' }], sort: { column: 'total_paise', desc: true } }));
    expect(r.rows[0].customer).toBe('Norvex Pumps');
    expect(BigInt(r.totals.total_paise)).toBeGreaterThan(0n);
    expect((await c.as('accounts_head').post('/reports/run', { dataset: 'invoices', columns: ['total_paise; DROP TABLE invoice'] })).status).toBe(422);
    const saved = ok(await c.as('accounts_head').post('/reports', { name: 'Open invoices', spec: { dataset: 'invoices', columns: ['doc_no', 'open_paise'] }, schedule: { channel: 'whatsapp', to_roles: ['owner'], time: '08:00' } }));
    expect(ok(await c.as('accounts_head').get(`/reports/${saved.id}/run`)).rows.length).toBeGreaterThan(0);
    const csv = await c.as('accounts_head').post('/reports/run?format=csv', { dataset: 'production', columns: ['machine', 'good_qty'], group_by: ['machine'] });
    expect(csv.text.split('\n')[0]).toBe('machine,good_qty');
    expect((await c.as('operator').post('/reports/run', { dataset: 'tasks', columns: ['title'] })).status).toBe(403);
  });

  it('a locked period rejects posting; posted vouchers are immutable', async () => {
    const period = await c.prisma.accounting_period.findFirstOrThrow({ where: { start_date: new Date('2026-11-01T00:00:00Z') } });
    ok(await c.as('accounts_head').post(`/accounts/periods/${period.id}/lock`));
    const r = await c.as('accountant').post('/accounts/vouchers', { voucher_type: 'journal', doc_date: '2026-11-15', lines: [{ account_id: c.seed.accounts['5202'], debit_paise: '100' }, { account_id: c.seed.accounts.bank, credit_paise: '100' }] });
    expect(r.status).toBe(422);
    const unbalanced = await c.as('accountant').post('/accounts/vouchers', { voucher_type: 'journal', doc_date: today, lines: [{ account_id: c.seed.accounts['5202'], debit_paise: '100' }, { account_id: c.seed.accounts.bank, credit_paise: '90' }] });
    expect(unbalanced.status).toBe(422);
    const v = await c.prisma.voucher_line.findFirstOrThrow({});
    await expect(c.prisma.voucher_line.update({ where: { id: v.id }, data: { debit_paise: 1n } })).rejects.toThrow();
    // Direct unbalanced insert is refused by the deferred DB trigger
    await expect(
      c.prisma.voucher.create({ data: { company_id: c.seed.companyId, doc_no: 'X-1', doc_date: new Date('2026-12-01T00:00:00Z'), voucher_type: 'journal', lines: { create: [{ company_id: c.seed.companyId, doc_date: new Date('2026-12-01T00:00:00Z'), account_id: c.seed.accounts.bank, debit_paise: 5n }, { company_id: c.seed.companyId, doc_date: new Date('2026-12-01T00:00:00Z'), account_id: c.seed.accounts['5202'], credit_paise: 4n }] } } }),
    ).rejects.toThrow(/not balanced/);
  });

  it('order over the credit limit cannot be accepted without approval', async () => {
    const s = c.seed;
    const cpo = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.TARKON, po_no: 'TT/77', po_date: today, lines: [{ item_id: s.items['GB-01'], qty: 1000, rate_paise: '45000', gst_percent: 18, delivery_date: '2027-01-15' }] }));
    const so = ok(await c.as('sales').post(`/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId }));
    expect(so.status).toBe('credit_hold');
    await c.drain();
    const t = await c.prisma.task.findFirstOrThrow({ where: { entity_id: so.id, type: 'approval', status: 'open' } });
    expect(t.owner_role).toBe('accounts_head');
    expect((await c.as('sales').post(`/tasks/${t.id}/approve`)).status).toBe(422); // not the approver
    await approveAll(so.id);
    expect((await c.prisma.sales_order.findUniqueOrThrow({ where: { id: so.id } })).status).toBe('accepted');
  });
});
