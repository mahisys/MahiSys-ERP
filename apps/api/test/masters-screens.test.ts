/** Endpoints behind the Masters page (new/edit forms, CSV import) and the item page's BOM / routing forms. */
import { Ctx, ok, setup, teardown } from './helpers';

describe('masters screens', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('creates and edits every master the way the form sends it', async () => {
    const s = c.seed;
    const item = ok(await c.as('design_engineering').post('/masters/item', { code: 'BR-02', name: 'Bracket 2', type: 'finished', uom: 'NOS', make_or_buy: 'make', hsn: '7326', gst_percent: 18, tracking: 'lot', lead_time_days: 3, standard_cost_paise: '12550', inspection_required: false }));
    expect(item.standard_cost_paise).toBe('12550');
    const edited = ok(await c.as('design_engineering').put(`/masters/item/${item.id}`, { name: 'Bracket 2 (zinc)', hsn: '73269099' }));
    expect(edited.name).toBe('Bracket 2 (zinc)');
    expect(edited.uom).toBe('NOS');
    // Sales can see items but not add them; the screen hides the button, the API refuses.
    expect((await c.as('sales').post('/masters/item', { code: 'X', name: 'X', type: 'raw', uom: 'NOS' })).status).toBe(403);
    // Bad HSN comes back in plain words.
    const bad = await c.as('design_engineering').post('/masters/item', { code: 'X1', name: 'X', type: 'raw', uom: 'NOS', hsn: '123' });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toMatch(/HSN/);

    const cust = ok(await c.as('owner').post('/masters/customer', { code: 'C-NEW', name: 'New Pumps', gstin: '27AAPFU0939F1ZV', state_code: '27', credit_days: 45, credit_limit_paise: '50000000', email: 'ap@newpumps.example' }));
    ok(await c.as('owner').put(`/masters/customer/${cust.id}`, { credit_days: 60, billing_address: '' }));
    const vendor = ok(await c.as('owner').post('/masters/vendor', { code: 'V-NEW', name: 'New Platers', gstin: '27AAPFU0939F1ZV', state_code: '27', pan: 'AAPFU0939F', msme_category: 'micro', agreed_credit_days: 30, tds_section: '194C', has_written_payment_agreement: true }));
    ok(await c.as('owner').put(`/masters/vendor/${vendor.id}`, { msme_category: null }));
    expect((await c.prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).msme_category).toBeNull();

    const wc = ok(await c.as('owner').post('/masters/work_centre', { code: 'LASER', name: 'Laser cutting', plant_id: s.plantId, hourly_rate_paise: '150000', available_minutes_per_day: 480, is_outside: false }));
    ok(await c.as('owner').post('/masters/machine', { code: 'LASER-1', name: 'Fibre laser 1', plant_id: s.plantId, work_centre_id: wc.id }));
    ok(await c.as('owner').post('/masters/warehouse', { code: 'AT-PLATE', name: 'At platers', plant_id: s.plantId, kind: 'at_vendor', party_id: vendor.id, is_valued: true }));
    ok(await c.as('owner').post('/masters/tool', { code: 'DIE-9', name: 'Blanking die', kind: 'die', life_limit: 50000, life_unit: 'strokes', warn_percent: 80 }));
    ok(await c.as('owner').post('/masters/transporter', { code: 'TR-2', name: 'Fast Roadways' }));
    const ins = ok(await c.as('owner').post('/masters/instrument', { code: 'MIC-1', name: 'Micrometer 0-25', calibration_due: '2027-06-30' }));
    ok(await c.as('owner').put(`/masters/instrument/${ins.id}`, { calibration_due: '2027-07-31' }));
  });

  it('imports opening stock from CSV: check first, then all-or-nothing', async () => {
    const tpl = ok(await c.as('owner').get('/imports/templates'));
    expect(tpl.opening_stock.csv).toBe('item_code,warehouse_code,lot_no,heat_no,qty,rate_rupees,as_of');
    const csv = `${tpl.opening_stock.csv}\r\nEN8-110,STORES,OPEN-001,H77,250,78.50,2026-04-01\r\nSTUD-M16,STORES,OPEN-002,,400,18,2026-04-01\r\n`;
    const bad = ok(await c.as('owner').post('/imports/opening_stock', { csv: csv.replace('STUD-M16', 'NOPE'), dry_run: true }));
    expect(bad.ok).toBe(false);
    expect(bad.errors).toEqual([{ row: 3, field: 'item_code', message: 'unknown item' }]);
    const check = ok(await c.as('owner').post('/imports/opening_stock', { csv, dry_run: true }));
    expect(check).toMatchObject({ ok: true, total: 2 });
    const lotsBefore = await c.prisma.lot.count({ where: { lot_no: 'OPEN-001' } });
    expect(lotsBefore).toBe(0);
    ok(await c.as('owner').post('/imports/opening_stock', { csv }));
    expect(await c.prisma.lot.count({ where: { lot_no: { in: ['OPEN-001', 'OPEN-002'] } } })).toBe(2);
  });

  it('creates a BOM draft, releases it, and saves a routing with an outside step', async () => {
    const s = c.seed;
    const item = ok(await c.as('design_engineering').post('/masters/item', { code: 'SH-02', name: 'Shaft 2', type: 'finished', uom: 'NOS', make_or_buy: 'make' }));
    const bom = ok(await c.as('design_engineering').post('/engineering/boms', { item_id: item.id, lines: [{ child_item_id: s.items['EN8-110'], qty: 1.8, uom: 'KGS', scrap_percent: 5, line_kind: 'bought' }] }));
    expect(bom.status).toBe('draft');
    ok(await c.as('design_engineering').post(`/engineering/boms/${bom.id}/release`, {}));
    const routing = ok(await c.as('design_engineering').post('/engineering/routings', { item_id: item.id, operations: [
      { seq: 10, name: 'Turning', work_centre_id: s.workCentres.CNC, setup_minutes: 30, cycle_minutes: 4.5, is_outside: false, is_inspection_point: false },
      { seq: 20, name: 'Zinc plating', work_centre_id: s.workCentres.PLATING, setup_minutes: 0, cycle_minutes: 0, is_outside: true, is_inspection_point: true, jobwork_vendor_id: Object.values(s.vendors)[0], jobwork_rate_paise: '1250' },
    ] }));
    expect(routing.operations).toHaveLength(2);
    const detail = ok(await c.as('design_engineering').get(`/engineering/items/${item.id}`));
    expect(detail.boms[0].status).toBe('released');
    expect(detail.tree.map((t: any) => t.code)).toEqual(['EN8-110']);
    expect(detail.routing.operations.map((o: any) => o.seq)).toEqual([10, 20]);
    expect(detail.routing.operations[1].jobwork_rate_paise).toBe('1250');
  });
});
