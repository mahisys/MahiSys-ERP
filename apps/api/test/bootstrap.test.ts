/** Production bootstrap: a real company with no demo data, first admin, user management. */
import 'reflect-metadata';
import request from 'supertest';
import { bootstrapCompany } from '@mahisys/db';
import { createApp } from '../src/main';
import { PrismaService } from '../src/common/prisma.service';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://mahisys:mahisys@localhost:5432/mahisys_erp_test';

describe('production bootstrap and user management', () => {
  let app: any;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createApp();
    await app.init();
    prisma = app.get(PrismaService);
    const rows: Array<{ tablename: string }> = await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await prisma.$executeRawUnsafe(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  });
  afterAll(async () => app.close());

  const input = { companyName: 'Acme Engineering Pvt Ltd', gstin: '', address: 'Plot 4, MIDC Bhosari', pincode: '411026', plantCode: 'BHOSARI', plantName: 'Bhosari Plant', adminEmail: 'it@acme.example', adminName: 'IT Admin', adminPassword: 'correct-horse-battery-1', now: new Date('2026-12-01T05:00:00Z') };

  it('validates input, creates the company with configuration but no demo data, and runs only once', async () => {
    const { computeGstinChecksum } = await import('@mahisys/domain');
    const first14 = '27ABCDE1234F1Z';
    input.gstin = first14 + computeGstinChecksum(first14);
    const good = computeGstinChecksum(first14);
    const wrong = first14 + (good === 'A' ? 'B' : 'A');
    await expect(bootstrapCompany(prisma as any, { ...input, gstin: wrong })).rejects.toThrow(/GSTIN/);
    await expect(bootstrapCompany(prisma as any, { ...input, adminPassword: 'short' })).rejects.toThrow(/12 characters/);
    const r = await bootstrapCompany(prisma as any, input);
    expect(r.fiscalYear).toBe('2026-27');
    expect(await prisma.item.count()).toBe(0);
    expect(await prisma.customer.count()).toBe(0);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.workflow_rule.count()).toBeGreaterThan(30);
    expect(await prisma.ledger_account.count({ where: { key: 'grni' } })).toBe(1);
    const inv = await prisma.number_series.findFirstOrThrow({ where: { doc_type: 'invoice' } });
    expect(inv.current_value).toBe(0);
    expect(await prisma.print_template.count()).toBe(1);
    expect((await prisma.gst_registration.findFirstOrThrow({})).state_name).toBe('Maharashtra');
    await expect(bootstrapCompany(prisma as any, input)).rejects.toThrow(/already exists/);
  });

  it('first admin signs in, changes the password, creates users with roles, deactivates them', async () => {
    const st = request(app.getHttpServer());
    const login = await st.post('/auth/login').send({ login: 'it@acme.example', password: input.adminPassword });
    expect(login.status).toBe(201);
    const H = { Authorization: `Bearer ${login.body.token}` };
    expect((await st.post('/auth/password').set(H).send({ current_password: 'wrong', new_password: 'another-long-password-2' })).status).toBe(401);
    expect((await st.post('/auth/password').set(H).send({ current_password: input.adminPassword, new_password: 'another-long-password-2' })).status).toBe(201);
    expect((await st.post('/auth/login').send({ login: 'it@acme.example', password: input.adminPassword })).status).toBe(401);
    const plant = await prisma.plant.findFirstOrThrow({});
    const u = await st.post('/admin/users').set(H).send({ name: 'Store Keeper', mobile: '9811111111', locale: 'mr', roles: [{ role_code: 'storekeeper', plant_id: plant.id }] });
    expect(u.status).toBe(201);
    expect((await st.post('/admin/users').set(H).send({ name: 'Xavier', email: 'x@acme.example', password: 'x-password-12345', roles: [{ role_code: 'wizard' }] })).status).toBe(422);
    const acc = await st.post('/admin/users').set(H).send({ name: 'Accounts', email: 'accounts@acme.example', password: 'accounts-password-123', roles: [{ role_code: 'accountant', plant_id: null }] });
    const accLogin = await st.post('/auth/login').send({ login: 'accounts@acme.example', password: 'accounts-password-123' });
    expect(accLogin.status).toBe(201);
    expect((await st.post('/admin/users').set({ Authorization: `Bearer ${accLogin.body.token}` }).send({ name: 'Y', email: 'y@acme.example', password: 'y-password-12345', roles: [{ role_code: 'owner' }] })).status).toBe(403);
    expect((await st.put(`/admin/users/${acc.body.id}`).set(H).send({ active: false })).status).toBe(200);
    expect((await st.get('/home').set({ Authorization: `Bearer ${accLogin.body.token}` })).status).toBe(401);
  });

  it('two-factor sign-in: setup, enable with recovery codes, login needs the code, recovery code works once, disable', async () => {
    const st = request(app.getHttpServer());
    const { totp } = await import('../src/common/totp');
    const login = await st.post('/auth/login').send({ login: 'it@acme.example', password: 'another-long-password-2' });
    const H = { Authorization: `Bearer ${login.body.token}` };
    const setup = await st.post('/auth/totp/setup').set(H);
    expect(setup.body.otpauth_url).toMatch(/^otpauth:\/\/totp\/MahiSys%20ERP:/);
    expect((await st.post('/auth/totp/enable').set(H).send({ code: '000000' })).status).toBe(422);
    const en = await st.post('/auth/totp/enable').set(H).send({ code: totp(setup.body.secret) });
    expect(en.body.recovery_codes).toHaveLength(8);
    expect((await st.get('/auth/me').set(H)).body.totp_enabled).toBe(true);
    // password alone no longer gives a session
    const step1 = await st.post('/auth/login').send({ login: 'it@acme.example', password: 'another-long-password-2' });
    expect(step1.body.totp_required).toBe(true);
    expect(step1.body.token).toBeUndefined();
    expect((await st.post('/auth/totp/verify').send({ challenge: step1.body.challenge, code: '123456' })).status).toBe(401);
    expect((await st.post('/auth/totp/verify').send({ challenge: step1.body.challenge + 'x', code: totp(setup.body.secret) })).status).toBe(401);
    const ok = await st.post('/auth/totp/verify').send({ challenge: step1.body.challenge, code: totp(setup.body.secret) });
    expect(ok.status).toBe(201);
    expect(ok.body.token).toBeTruthy();
    // a recovery code works exactly once
    const s2 = await st.post('/auth/login').send({ login: 'it@acme.example', password: 'another-long-password-2' });
    expect((await st.post('/auth/totp/verify').send({ challenge: s2.body.challenge, code: en.body.recovery_codes[0] })).status).toBe(201);
    const s3 = await st.post('/auth/login').send({ login: 'it@acme.example', password: 'another-long-password-2' });
    expect((await st.post('/auth/totp/verify').send({ challenge: s3.body.challenge, code: en.body.recovery_codes[0] })).status).toBe(401);
    const H2 = { Authorization: `Bearer ${ok.body.token}` };
    // lost phone: an unused recovery code turns two-factor off; a used one does not
    expect((await st.post('/auth/totp/disable').set(H2).send({ code: en.body.recovery_codes[0] })).status).toBe(422);
    expect((await st.post('/auth/totp/disable').set(H2).send({ code: en.body.recovery_codes[1] })).status).toBe(201);
    expect((await st.post('/auth/login').send({ login: 'it@acme.example', password: 'another-long-password-2' })).body.token).toBeTruthy();
    const all = await st.get('/admin/users/all').set(H2);
    expect(all.body.find((u: any) => u.email === 'it@acme.example').roles.map((r: any) => r.role_code).sort()).toEqual(['owner', 'system_admin']);
    expect((await st.get('/admin/roles').set(H2)).body.length).toBeGreaterThan(20);
  });
});
