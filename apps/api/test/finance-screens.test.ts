/** Endpoints behind the direct sales order, receipt, accounts, job-work and compliance screens. */
import { Ctx, ok, setup, teardown, today } from './helpers';

describe('finance screens', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('makes a sales order from a customer PO that has no quotation', async () => {
    const s = c.seed;
    const cpo = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.NORVEX, po_no: 'NVX/PO/DIRECT-1', po_date: today, payment_terms: '30 days', lines: [{ item_id: s.items['FA-80'], qty: 20, rate_paise: '165000', gst_percent: 18, delivery_date: '2026-12-30' }] }));
    expect(cpo.status).toBe('matched');
    expect(cpo.quotation_id).toBeNull();
    const so = ok(await c.as('sales').post(`/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId }));
    expect(['accepted', 'credit_hold']).toContain(so.status);
    const t = ok(await c.as('sales').get(`/sales/orders/${so.id}`));
    expect(JSON.stringify(t)).toContain(so.doc_no);
  });

  it('records a customer receipt allocated across open invoices with TDS', async () => {
    const s = c.seed;
    const plant = await c.prisma.plant.findUniqueOrThrow({ where: { id: s.plantId } });
    const mk = (doc_no: string, total: bigint) =>
      c.prisma.invoice.create({ data: { company_id: s.companyId, plant_id: s.plantId, gst_registration_id: plant.gst_registration_id, doc_no, doc_date: new Date('2026-11-20T00:00:00Z'), customer_id: s.customers.NORVEX, place_of_supply: '27', taxable_paise: total, total_paise: total, due_date: new Date('2026-12-20T00:00:00Z') } });
    const a = await mk('INV/T/1', 100000n);
    const b = await mk('INV/T/2', 50000n);
    const listed = ok(await c.as('accountant').get(`/dispatch/invoices?pageSize=50&sort=due_date&filter=${encodeURIComponent(JSON.stringify({ customer_id: s.customers.NORVEX, status: 'saved', doc_type: 'INV' }))}`));
    expect(listed.data.map((i: any) => i.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const over = await c.as('accountant').post('/finance/receipts', { customer_id: s.customers.NORVEX, bank_ledger_id: s.accounts.bank, doc_date: today, allocations: [{ invoice_id: b.id, amount_paise: '50001' }] });
    expect(over.status).toBe(422);
    const pay = ok(await c.as('accountant').post('/finance/receipts', { customer_id: s.customers.NORVEX, bank_ledger_id: s.accounts.bank, doc_date: today, reference: 'UTR 99', tds_paise: '1000', allocations: [{ invoice_id: a.id, amount_paise: '100000' }, { invoice_id: b.id, amount_paise: '20000' }] }));
    expect(BigInt(pay.amount_paise)).toBe(119000n);
    expect((await c.prisma.invoice.findUniqueOrThrow({ where: { id: b.id } })).received_paise).toBe(20000n);
  });

  it('adds a ledger account, posts and reverses a voucher, locks a period', async () => {
    const s = c.seed;
    const chart = ok(await c.as('accounts_head').get('/accounts/chart'));
    const group = chart.groups.find((g: any) => /indirect/i.test(g.name)) ?? chart.groups[0];
    const acc = ok(await c.as('accounts_head').post('/accounts/ledger-accounts', { code: '9901', name: 'Test electricity', group_id: group.id }));
    expect(acc.is_bank).toBe(false);
    const v = ok(await c.as('accountant').post('/accounts/vouchers', { voucher_type: 'journal', doc_date: today, narration: 'Electricity for November', lines: [{ account_id: acc.id, debit_paise: '250000' }, { account_id: s.accounts.bank, credit_paise: '250000' }] }));
    expect((await c.as('accountant').post(`/accounts/vouchers/${v.id}/reverse`, { doc_date: today, reason: 'Wrong month' })).status).toBe(403); // accountant cannot cancel
    const r = ok(await c.as('accounts_head').post(`/accounts/vouchers/${v.id}/reverse`, { doc_date: today, reason: 'Wrong month' }));
    expect(r.reversal_of).toBe(v.id);
    expect((await c.prisma.voucher.findUniqueOrThrow({ where: { id: v.id } })).status).toBe('reversed');

    const periods = ok(await c.as('accountant').get('/accounts/periods'));
    const oct = periods.find((p: any) => p.start_date.startsWith('2026-10-01'));
    expect((await c.as('accountant').post(`/accounts/periods/${oct.id}/lock`)).status).toBe(403);
    expect(ok(await c.as('accounts_head').post(`/accounts/periods/${oct.id}/lock`)).locked).toBe(true);
    expect((await c.as('accounts_head').post('/accounts/periods/00000000-0000-4000-8000-000000000000/lock')).status).toBe(404);
  });

  it('matches a bank statement line by hand, only on the same bank and amount', async () => {
    const s = c.seed;
    const bank = ok(await c.as('accounts_head').get('/accounts/banks'))[0];
    const v = ok(await c.as('accountant').post('/accounts/vouchers', { voucher_type: 'payment', doc_date: today, narration: 'Courier', lines: [{ account_id: s.accounts['5202'], debit_paise: '123400' }, { account_id: bank.ledger_account_id, credit_paise: '123400' }] }));
    const vl = v.lines.find((l: any) => l.account_id === bank.ledger_account_id);
    // Bank dates outside the auto-match window (±3 days), so the lines stay open for a manual match.
    const csv = 'date,description,reference,debit,credit\n2026-11-25,COURIER A,,1234.00,\n2026-11-25,COURIER B,,1234.00,\n2026-11-25,FEE,,10.00,';
    ok(await c.as('accounts_head').post(`/accounts/banks/${bank.id}/statement`, { csv }));
    const brs = ok(await c.as('accounts_head').get(`/accounts/banks/${bank.id}/brs?as_of=${today}`));
    const line = brs.not_in_books.find((x: any) => x.description === 'COURIER A');
    const fee = brs.not_in_books.find((x: any) => x.description === 'FEE');
    expect(line.id).toBeTruthy();
    expect(brs.unpresented.find((x: any) => x.id === vl.id)).toBeTruthy();
    expect((await c.as('accounts_head').post(`/accounts/banks/${bank.id}/match`, { statement_line_id: fee.id, voucher_line_id: vl.id })).status).toBe(422);
    const other = v.lines.find((l: any) => l.account_id !== bank.ledger_account_id);
    expect((await c.as('accounts_head').post(`/accounts/banks/${bank.id}/match`, { statement_line_id: line.id, voucher_line_id: other.id })).status).toBe(422);
    ok(await c.as('accounts_head').post(`/accounts/banks/${bank.id}/match`, { statement_line_id: line.id, voucher_line_id: vl.id }));
    const b2 = brs.not_in_books.find((x: any) => x.description === 'COURIER B');
    expect((await c.as('accounts_head').post(`/accounts/banks/${bank.id}/match`, { statement_line_id: b2.id, voucher_line_id: vl.id })).status).toBe(422); // already used
    const after = ok(await c.as('accounts_head').get(`/accounts/banks/${bank.id}/brs?as_of=${today}`));
    expect(after.unpresented.find((x: any) => x.id === vl.id)).toBeUndefined();
  });

  it('job work: challan, send, receipt with good and rejected qty, close, bill', async () => {
    const s = c.seed;
    const ch = ok(await c.as('purchase').post('/jobwork/challans', { plant_id: s.plantId, vendor_id: s.vendors.BRIXEL, process: 'Zinc plating', rate_per_unit_paise: '1800', expected_days: 5, doc_date: today, goods_kind: 'inputs', lines: [{ item_id: s.items['FB-80'], qty: 100 }] }));
    expect(ch.status).toBe('draft');
    ok(await c.as('purchase').post(`/jobwork/challans/${ch.id}/send`));
    ok(await c.as('storekeeper').post('/jobwork/receipts', { challan_line_id: ch.lines[0].id, doc_date: today, qty_received: 95, process_loss: 3 }));
    expect((await c.as('purchase_head').post(`/jobwork/challans/${ch.id}/close`)).status).toBe(422); // 2 unexplained
    ok(await c.as('storekeeper').post('/jobwork/receipts', { challan_line_id: ch.lines[0].id, doc_date: today, qty_received: 0, scrap_returned: 2 }));
    expect((await c.prisma.jobwork_challan.findUniqueOrThrow({ where: { id: ch.id } })).status).toBe('received');
    ok(await c.as('purchase_head').post(`/jobwork/challans/${ch.id}/close`));
    expect((await c.as('accountant').post('/jobwork/bills', { challan_id: ch.id, vendor_invoice_no: 'BX/1', doc_date: today, qty: 96 })).status).toBe(422);
    const bill = ok(await c.as('accountant').post('/jobwork/bills', { challan_id: ch.id, vendor_invoice_no: 'BX/1', doc_date: today, qty: 95 }));
    expect(BigInt(bill.taxable_paise)).toBe(171000n);
  });

  it('marks a compliance calendar item done', async () => {
    const s = c.seed;
    const item = await c.prisma.statutory_calendar_item.create({ data: { company_id: s.companyId, name: 'GSTR-3B for November', category: 'gst', due_date: new Date('2026-12-20T00:00:00Z'), owner_role: 'accountant' } });
    const cal = ok(await c.as('accountant').get('/compliance/calendar'));
    expect(cal.map((x: any) => x.id)).toContain(item.id);
    expect((await c.as('sales').put(`/compliance/calendar/${item.id}/done`, {})).status).toBe(403);
    expect(ok(await c.as('accountant').put(`/compliance/calendar/${item.id}/done`, {})).status).toBe('done');
  });

  it('adds bank accounts: the first takes the ready-made ledger, the next gets its own', async () => {
    const before = ok(await c.as('accounts_head').get('/accounts/banks'));
    const b1 = ok(await c.as('accounts_head').post('/accounts/banks', { bank_name: 'Axis Bank', account_no: '917020012345678', ifsc: 'utib0000123' }));
    expect(b1.account_no_masked).toBe('XXXXXX5678');
    expect(b1.ifsc).toBe('UTIB0000123');
    const b2 = ok(await c.as('accounts_head').post('/accounts/banks', { bank_name: 'ICICI Bank', account_no: '000405001234', ifsc: 'ICIC0000004' }));
    expect(b2.ledger_account_id).not.toBe(b1.ledger_account_id);
    expect(ok(await c.as('accounts_head').get('/accounts/banks')).length).toBe(before.length + 2);
    const ledger = await c.prisma.ledger_account.findUniqueOrThrow({ where: { id: b2.ledger_account_id } });
    expect(ledger.is_bank).toBe(true);
    expect((await c.as('accounts_head').post('/accounts/banks', { bank_name: 'ICICI Bank', account_no: '000405001234', ifsc: 'ICIC0000004' })).status).toBe(422);
    expect((await c.as('accounts_head').post('/accounts/banks', { bank_name: 'X Bank', account_no: '1234567', ifsc: 'bad' })).status).toBe(400);
    expect((await c.as('sales').post('/accounts/banks', { bank_name: 'Axis Bank', account_no: '917020099999', ifsc: 'UTIB0000123' })).status).toBe(403);
  });
});
