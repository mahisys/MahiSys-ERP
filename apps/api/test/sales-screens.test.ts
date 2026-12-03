/** Endpoints behind the enquiry → quotation → customer PO → sales order screens. */
import { Ctx, ok, setup, teardown, today } from './helpers';

describe('sales screens', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('takes an enquiry to a sales order and marks the enquiry won', async () => {
    const s = c.seed;
    const enq = ok(await c.as('sales').post('/sales/enquiries', { plant_id: s.plantId, customer_id: s.customers.NORVEX, doc_date: today, required_by: '2026-12-28', lines: [{ item_id: s.items['FA-80'], description: 'Flange', qty: 50, uom: 'NOS' }, { description: 'New bracket', qty: 10, uom: 'NOS' }] }));
    const detail = ok(await c.as('sales').get(`/sales/enquiries/${enq.id}`));
    expect(detail.lines).toHaveLength(2);
    expect(detail.quotations).toEqual([]);
    const line = detail.lines.find((l: any) => l.item_id);
    const cs = ok(await c.as('sales').post('/sales/cost-sheets', { item_id: line.item_id, enquiry_line_id: line.id, customer_id: s.customers.NORVEX, quantity: 50 }));
    const quote = ok(await c.as('sales').post('/sales/quotations', { plant_id: s.plantId, customer_id: s.customers.NORVEX, enquiry_id: enq.id, doc_date: today, payment_terms: '30 days', lines: [{ item_id: line.item_id, qty: 50, delivery_date: '2026-12-28', cost_sheet_id: cs.id, rate_paise: '170000' }] }));
    ok(await c.as('sales').post(`/sales/quotations/${quote.id}/send`));
    const after = ok(await c.as('sales').get(`/sales/enquiries/${enq.id}`));
    expect(after.status).toBe('quoted');
    expect(after.quotations[0].id).toBe(quote.id);

    const cpo = ok(await c.as('sales').post('/sales/customer-pos', { customer_id: s.customers.NORVEX, quotation_id: quote.id, po_no: 'NVX/PO/500', po_date: today, payment_terms: '30 days', lines: [{ item_id: line.item_id, qty: 50, rate_paise: '170000', gst_percent: 18, delivery_date: '2026-12-28' }] }));
    expect(cpo.status).toBe('matched');
    const listed = ok(await c.as('sales').get(`/sales/customer-pos?quotation_id=${quote.id}`));
    expect(listed.map((p: any) => p.id)).toEqual([cpo.id]);
    const so = ok(await c.as('sales').post(`/sales/customer-pos/${cpo.id}/order`, { plant_id: s.plantId }));
    expect(['accepted', 'credit_hold']).toContain(so.status);
    expect((await c.prisma.enquiry.findUniqueOrThrow({ where: { id: enq.id } })).status).toBe('won');
  });
});
