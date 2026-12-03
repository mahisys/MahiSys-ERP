/** Read endpoints behind the indent → PO → GRN → bill → payment and stores (issue, transfer, cycle count) screens. */
import { Ctx, ok, setup, teardown, today } from './helpers';

describe('purchase and stores screens', () => {
  let c: Ctx;
  const roleOf = (userId: string) => Object.entries(c.seed.users).find(([, id]) => id === userId)![0];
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

  it('shows indent lines, PO receipts and bills, and the billable GRN lines of a vendor', async () => {
    const s = c.seed;
    // EN8 has no rate contract, so the approved indent waits for a manual PO
    const indent = ok(await c.as('planner').post('/purchase/indents', { plant_id: s.plantId, doc_date: today, lines: [{ item_id: s.items['EN8-110'], qty: 300 }] }));
    await approveAll(indent.id);
    const ind = ok(await c.as('purchase').get(`/purchase/indents/${indent.id}`));
    expect(ind.status).toBe('approved');
    expect(ind.lines[0].item_code).toBe('EN8-110');
    expect(ind.orders).toEqual([]);
    const enPo = ok(await c.as('purchase').post('/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['EN8-110'], qty: 300, rate_paise: '7100', due_date: '2026-12-10', indent_line_id: ind.lines[0].id }] }));
    const after = ok(await c.as('purchase').get(`/purchase/indents/${indent.id}`));
    expect(after.orders.map((o: any) => o.id)).toEqual([enPo.id]);
    expect(after.status).toBe('ordered');
    expect(Number(after.lines[0].ordered_qty)).toBe(300);

    const po = ok(await c.as('purchase').post('/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['BOX-80'], qty: 200, rate_paise: '3500', due_date: '2026-12-10' }] }));
    await approveAll(po.id);

    const grn = ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, vendor_invoice_no: 'HS/2001', lines: [{ po_line_id: po.lines[0].id, item_id: s.items['BOX-80'], received_qty: 200 }] }));
    const grnDetail = ok(await c.as('storekeeper').get(`/stores/grns/${grn.id}`));
    expect(grnDetail.vendor_name).toBeTruthy();
    expect(grnDetail.lines[0]).toMatchObject({ po_id: po.id, po_no: po.doc_no, item_code: 'BOX-80' });
    // Storekeeper sees the PO with its GRN but not the bills
    const asStores = ok(await c.as('storekeeper').get(`/purchase/orders/${po.id}`));
    expect(asStores.vendor_name).toBeTruthy();
    expect(asStores.lines[0].item_code).toBe('BOX-80');
    expect(Number(asStores.lines[0].received_qty)).toBe(200);
    expect(asStores.grns.map((g: any) => g.id)).toEqual([grn.id]);
    expect(asStores.bills).toEqual([]);

    const billable = ok(await c.as('accountant').get(`/purchase/billable?vendor_id=${s.vendors.HALVORA}`));
    const row = billable.find((r: any) => r.grn_line_id === grn.lines[0].id);
    expect(row).toMatchObject({ po_id: po.id, po_no: po.doc_no, accepted_qty: 200, billed_qty: 0, item_code: 'BOX-80' });
    expect(String(row.po_rate_paise)).toBe('3500');

    const bill = ok(await c.as('accountant').post('/purchase/bills', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, vendor_invoice_no: 'HS/2001', vendor_invoice_date: today, doc_date: today, lines: [{ grn_line_id: row.grn_line_id, qty: 200, rate_paise: '3500' }] }));
    expect(bill.match_status).toBe('matched');
    const billable2 = ok(await c.as('accountant').get(`/purchase/billable?vendor_id=${s.vendors.HALVORA}`));
    expect(billable2.find((r: any) => r.grn_line_id === grn.lines[0].id)).toBeUndefined();
    const withBill = ok(await c.as('owner').get(`/purchase/orders/${po.id}`));
    expect(withBill.bills.map((b: any) => b.id)).toEqual([bill.id]);
    expect(withBill.lines[0].billed_qty).toBe(200);
    expect((await c.as('storekeeper').get(`/purchase/billable?vendor_id=${s.vendors.HALVORA}`)).status).toBe(403);
  });

  it('lists transfers and cycle counts and opens a count with its lines', async () => {
    const s = c.seed;
    const po = ok(await c.as('purchase').post('/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty: 100, rate_paise: '1800', due_date: '2026-12-10' }] }));
    await approveAll(po.id);
    ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ po_line_id: po.lines[0].id, item_id: s.items['STUD-M16'], received_qty: 100 }] }));
    const t = ok(await c.as('storekeeper').post('/stores/transfers', { from_warehouse_id: s.warehouses.STORES, to_warehouse_id: s.warehouses.WIP, item_id: s.items['STUD-M16'], qty: 10, doc_date: today }));
    const transfers = ok(await c.as('storekeeper').get('/stores/transfers?sort=-created_at'));
    expect(transfers.data[0]).toMatchObject({ id: t.id, item_code: 'STUD-M16' });

    const cc = ok(await c.as('storekeeper').post('/stores/cycle-counts', { warehouse_id: s.warehouses.STORES, doc_date: today, item_ids: [s.items['STUD-M16']] }));
    const list = ok(await c.as('storekeeper').get('/stores/cycle-counts?sort=-created_at'));
    expect(list.data[0].id).toBe(cc.id);
    const detail = ok(await c.as('storekeeper').get(`/stores/cycle-counts/${cc.id}`));
    expect(detail.lines[0]).toMatchObject({ item_code: 'STUD-M16' });
    expect(Number(detail.lines[0].book_qty)).toBe(90);
    ok(await c.as('storekeeper').post(`/stores/cycle-counts/${cc.id}/count`, { counts: [{ line_id: detail.lines[0].id, counted_qty: 88 }] }));
    ok(await c.as('stores_head').post(`/stores/cycle-counts/${cc.id}/approve`));
    expect((ok(await c.as('storekeeper').get(`/stores/cycle-counts/${cc.id}`))).status).toBe('approved');

    const issues = ok(await c.as('storekeeper').get('/stores/issues'));
    expect(Array.isArray(issues.data)).toBe(true);
  });

  async function receive(qty: number) {
    const s = c.seed;
    const po = ok(await c.as('purchase').post('/purchase/orders', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty, rate_paise: '1800', due_date: '2026-12-10' }] }));
    await approveAll(po.id);
    return ok(await c.as('storekeeper').post('/stores/grns', { plant_id: s.plantId, vendor_id: s.vendors.HALVORA, doc_date: today, lines: [{ po_line_id: po.lines[0].id, item_id: s.items['STUD-M16'], received_qty: qty }] }));
  }
  const noLotBalance = async (itemId: string) => {
    const r: Array<{ q: string }> = await c.prisma.$queryRaw`SELECT COALESCE(SUM(qty_in)-SUM(qty_out),0) AS q FROM stock_ledger_entry WHERE item_id = ${itemId}::uuid AND lot_id IS NULL`;
    return Number(r[0].q);
  };

  it('a transfer with no lot chosen moves real lots, never "no lot" stock; counts are per lot', async () => {
    const s = c.seed;
    await receive(40);
    ok(await c.as('storekeeper').post('/stores/transfers', { from_warehouse_id: s.warehouses.STORES, to_warehouse_id: s.warehouses.WIP, item_id: s.items['STUD-M16'], qty: 5, doc_date: today }));
    expect(await noLotBalance(s.items['STUD-M16'])).toBe(0);
    const cc = ok(await c.as('stores_head').post('/stores/cycle-counts', { warehouse_id: s.warehouses.STORES, doc_date: today, item_ids: [s.items['STUD-M16']] }));
    expect(cc.lines.length).toBeGreaterThan(0);
    expect(cc.lines.every((l: any) => l.lot_id)).toBe(true);
    ok(await c.as('stores_head').post(`/stores/cycle-counts/${cc.id}/count`, { counts: cc.lines.map((l: any, i: number) => ({ line_id: l.id, counted_qty: Number(l.book_qty) - (i === 0 ? 1 : 0) })) }));
    ok(await c.as('stores_head').post(`/stores/cycle-counts/${cc.id}/approve`));
    expect(await noLotBalance(s.items['STUD-M16'])).toBe(0);
    expect(ok(await c.as('stores_head').get(`/stores/cycle-counts/${cc.id}`)).lines[0].lot_no).toBeTruthy();
  });

  it('issues consumables to a department and books the cost as expense', async () => {
    const s = c.seed;
    await receive(10);
    const before = await c.prisma.voucher.count();
    const iss = ok(await c.as('stores_head').post('/stores/issues', { department: 'Tool room', plant_id: s.plantId, doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty: 1 }] }));
    expect(iss.department).toBe('Tool room');
    expect(iss.work_order_id).toBeNull();
    expect(await c.prisma.voucher.count()).toBeGreaterThan(before);
    expect((await c.as('stores_head').post('/stores/issues', { doc_date: today, lines: [{ item_id: s.items['STUD-M16'], qty: 1 }] })).status).toBe(422);
  });
});
