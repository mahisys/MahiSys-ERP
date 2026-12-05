/** Endpoints added for the production, maintenance and admin screens (portal logins, open downtime). */
import request from 'supertest';
import { Ctx, ok, setup, teardown } from './helpers';

describe('ops screens', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  const login = async (loginId: string, password: string) => request(c.app.getHttpServer()).post('/auth/login').send({ login: loginId, password });

  it('system admin creates customer and vendor portal logins that only reach the portal', async () => {
    const s = c.seed;
    const cust = ok(await c.as('system_admin').post('/admin/portal-users', { realm: 'customer', party_id: s.customers.NORVEX, name: 'Norvex stores', email: 'Stores@Norvex.example', password: 'portal-pass-123' }));
    expect(cust).toMatchObject({ realm: 'customer', party_id: s.customers.NORVEX, email: 'stores@norvex.example' });
    expect(cust.party_name).toBeTruthy();
    const vend = ok(await c.as('system_admin').post('/admin/portal-users', { realm: 'vendor', party_id: s.vendors.MIVON, name: 'Mivon dispatch', mobile: '9876500011' }));
    expect(vend.realm).toBe('vendor');

    // Listed with realm and party for the "Portal logins" section; never in the staff directory.
    const all = ok(await c.as('system_admin').get('/admin/users/all'));
    expect(all.find((u: any) => u.id === cust.id)).toMatchObject({ realm: 'customer', party_id: s.customers.NORVEX, active: true });
    expect(ok(await c.as('system_admin').get('/admin/users')).some((u: any) => u.id === cust.id)).toBe(false);

    // The login works and sees its own portal, but no staff endpoint.
    const r = await login('stores@norvex.example', 'portal-pass-123');
    expect(r.status).toBe(201);
    expect(r.body.user.realm).toBe('customer');
    const st = request(c.app.getHttpServer());
    expect((await st.get('/portal/orders').set('Authorization', `Bearer ${r.body.token}`)).status).toBe(200);
    expect((await st.get('/sales/orders').set('Authorization', `Bearer ${r.body.token}`)).status).toBe(403);
    expect((await st.get('/portal/rfqs').set('Authorization', `Bearer ${r.body.token}`)).status).toBe(422);

    // Reset password / deactivate go through the existing PUT /admin/users/:id.
    ok(await c.as('system_admin').put(`/admin/users/${cust.id}`, { active: false }));
    expect((await st.get('/portal/orders').set('Authorization', `Bearer ${r.body.token}`)).status).toBe(401);
  });

  it('rejects bad portal logins and non-admins', async () => {
    const s = c.seed;
    // Vendor id given as a customer.
    const wrong = await c.as('system_admin').post('/admin/portal-users', { realm: 'customer', party_id: s.vendors.MIVON, name: 'Wrong', email: 'x@y.example', password: 'portal-pass-123' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.field).toBe('party_id');
    // Email already used by a staff user.
    const dup = await c.as('system_admin').post('/admin/portal-users', { realm: 'customer', party_id: s.customers.NORVEX, name: 'Dup', email: 'neha@precision.example', password: 'portal-pass-123' });
    expect(dup.status).toBe(422);
    expect(dup.body.field).toBe('email');
    // Needs a way to sign in.
    expect((await c.as('system_admin').post('/admin/portal-users', { realm: 'vendor', party_id: s.vendors.MIVON, name: 'No login' })).status).toBe(422);
    expect((await c.as('system_admin').post('/admin/portal-users', { realm: 'vendor', party_id: s.vendors.MIVON, name: 'Email only', email: 'e@mivon.example' })).body.field).toBe('password');
    // Same guard as /admin/users.
    expect((await c.as('sales').post('/admin/portal-users', { realm: 'customer', party_id: s.customers.NORVEX, name: 'Sneaky', email: 's@n.example', password: 'portal-pass-123' })).status).toBe(403);
  });

  it('lists open downtime so a supervisor can end it; breakdown downtime names its ticket', async () => {
    const s = c.seed;
    const dt = ok(await c.as('production_supervisor').post('/production/downtime', { machine_id: s.machines['CNC-1'], reason_code: 'no_material', start_at: c.clock.now().toISOString(), note: 'Waiting for bar stock' }));
    ok(await c.as('operator').post('/maintenance/breakdowns', { machine_id: s.machines['CNC-2'], symptom: 'Coolant pump not running' }));
    const open = ok(await c.as('production_supervisor').get(`/production/downtime?plant_id=${s.plantId}`));
    expect(open.find((r: any) => r.id === dt.id)).toMatchObject({ reason_code: 'no_material', breakdown_doc_no: null });
    expect(open.find((r: any) => r.machine_id === s.machines['CNC-2']).breakdown_doc_no).toBeTruthy();
    ok(await c.as('production_supervisor').post(`/production/downtime/${dt.id}/end`));
    expect(ok(await c.as('production_supervisor').get('/production/downtime')).some((r: any) => r.id === dt.id)).toBe(false);
  });
});
