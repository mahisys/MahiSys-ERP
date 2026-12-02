/**
 * Production bootstrap: one real company with its configuration and a first administrator —
 * no demo data. Run once per customer instance (locally or as a Cloud Run job):
 *
 *   BOOTSTRAP_COMPANY_NAME="Acme Engineering Pvt Ltd" BOOTSTRAP_GSTIN=27ABCDE1234F1Z5 \
 *   BOOTSTRAP_ADDRESS="Plot 4, MIDC Bhosari" BOOTSTRAP_PINCODE=411026 \
 *   BOOTSTRAP_PLANT_CODE=BHOSARI BOOTSTRAP_PLANT_NAME="Bhosari Plant" \
 *   BOOTSTRAP_ADMIN_EMAIL=it@acme.example BOOTSTRAP_ADMIN_NAME="IT Admin" BOOTSTRAP_ADMIN_PASSWORD=... \
 *   node packages/db/dist/seed/bootstrap.js
 *
 * Refuses to run when a company already exists. Statutory settings come with
 * needs_verification = true and must be confirmed by a chartered accountant before go-live.
 */
import * as argon2 from 'argon2';
import { fiscalYearOf, gstStateName, validateGstin, validatePan } from '@mahisys/domain';
import { PrismaClient } from '../../generated/client';
import { seedFoundation } from './foundation';

export interface BootstrapInput {
  companyName: string;
  legalName?: string;
  gstin: string;
  address: string;
  pincode: string;
  pan?: string;
  cin?: string;
  plantCode: string;
  plantName: string;
  adminEmail: string;
  adminName: string;
  adminPassword: string;
  einvoiceApplicable?: boolean;
  now?: Date;
}

export function readBootstrapEnv(env: NodeJS.ProcessEnv): BootstrapInput {
  const need = (k: string) => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`${k} is required`);
    return v;
  };
  return {
    companyName: need('BOOTSTRAP_COMPANY_NAME'),
    legalName: env.BOOTSTRAP_LEGAL_NAME?.trim() || undefined,
    gstin: need('BOOTSTRAP_GSTIN').toUpperCase(),
    address: need('BOOTSTRAP_ADDRESS'),
    pincode: need('BOOTSTRAP_PINCODE'),
    pan: env.BOOTSTRAP_PAN?.trim().toUpperCase() || undefined,
    cin: env.BOOTSTRAP_CIN?.trim() || undefined,
    plantCode: need('BOOTSTRAP_PLANT_CODE').toUpperCase(),
    plantName: need('BOOTSTRAP_PLANT_NAME'),
    adminEmail: need('BOOTSTRAP_ADMIN_EMAIL').toLowerCase(),
    adminName: need('BOOTSTRAP_ADMIN_NAME'),
    adminPassword: need('BOOTSTRAP_ADMIN_PASSWORD'),
    einvoiceApplicable: env.BOOTSTRAP_EINVOICE !== 'false',
  };
}

export async function bootstrapCompany(prisma: PrismaClient, i: BootstrapInput) {
  if ((await prisma.company.count()) > 0) throw new Error('A company already exists in this database; bootstrap runs only once.');
  const g = validateGstin(i.gstin);
  if (!g.valid) throw new Error(`GSTIN is not valid: ${g.reason}`);
  const pan = i.pan ?? g.pan!;
  if (!validatePan(pan).valid) throw new Error('PAN is not valid');
  if (!/^\d{6}$/.test(i.pincode)) throw new Error('PIN code must be 6 digits');
  if (i.adminPassword.length < 12) throw new Error('Admin password must be at least 12 characters');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(i.adminEmail)) throw new Error('Admin email is not valid');
  const fy = fiscalYearOf(i.now ?? new Date());
  const stateCode = g.stateCode!;
  const legal = i.legalName ?? i.companyName;

  return prisma.$transaction(async (tx) => {
    const db = tx as unknown as PrismaClient;
    const company = await db.company.create({ data: { name: i.companyName, legal_name: legal, pan, cin: i.cin, einvoice_applicable: i.einvoiceApplicable ?? true } });
    const c = company.id;
    const reg = await db.gst_registration.create({ data: { company_id: c, gstin: i.gstin, state_code: stateCode, state_name: gstStateName(stateCode), legal_name: legal, address: i.address, pincode: i.pincode, is_default: true, gsp_mode: 'sandbox' } });
    // ASSUMPTION: two shifts, Monday to Saturday, until the customer edits the calendar.
    const cal = await db.working_calendar.create({ data: { company_id: c, name: `${i.plantName} calendar`, shifts: [{ code: 'A', start: '06:00', end: '14:30' }, { code: 'B', start: '14:30', end: '23:00' }], working_weekdays: [1, 2, 3, 4, 5, 6], holidays: [] } });
    const plant = await db.plant.create({ data: { company_id: c, gst_registration_id: reg.id, code: i.plantCode, name: i.plantName, working_calendar_id: cal.id, address: i.address } });
    await db.shift.createMany({ data: [{ company_id: c, plant_id: plant.id, code: 'A', name: 'Shift A', start_time: '06:00', end_time: '14:30' }, { company_id: c, plant_id: plant.id, code: 'B', name: 'Shift B', start_time: '14:30', end_time: '23:00' }] });
    for (const [code, name, kind, valued] of [['STORES', 'Main Stores', 'stores', true], ['QC-HOLD', 'QC Hold', 'qc_hold', true], ['REJ', 'Rejected', 'rejected', true], ['WIP', 'Shop floor WIP', 'wip', true], ['FG', 'Finished Goods', 'fg', true], ['CUST', 'Customer-owned material', 'customer_owned', false]] as Array<[string, string, string, boolean]>) {
      await db.warehouse.create({ data: { company_id: c, plant_id: plant.id, code, name, kind, is_valued: valued } });
    }
    await seedFoundation(db, c, { fyStart: fy.start.toISOString().slice(0, 10) });
    const hash = await argon2.hash(i.adminPassword, { type: argon2.argon2id });
    const admin = await db.user.create({ data: { company_id: c, name: i.adminName, email: i.adminEmail, password_hash: hash, role_assignments: { create: [{ company_id: c, role_code: 'owner', plant_id: null }, { company_id: c, role_code: 'system_admin', plant_id: null }] } } });
    await db.audit_log.create({ data: { company_id: c, entity_type: 'company', entity_id: c, action: 'bootstrap', new_value: { company: i.companyName, gstin: i.gstin, plant: i.plantCode, admin: i.adminEmail } } });
    return { companyId: c, plantId: plant.id, adminId: admin.id, fiscalYear: fy.code };
  }, { timeout: 120000 });
}

if (require.main === module) {
  const prisma = new PrismaClient();
  bootstrapCompany(prisma, readBootstrapEnv(process.env))
    .then((r) => {
      // Never print the password.
      console.log(JSON.stringify({ level: 'info', msg: 'company bootstrapped', ...r }));
      return prisma.$disconnect();
    })
    .catch(async (e) => {
      console.error(JSON.stringify({ level: 'fatal', msg: 'bootstrap failed', error: e.message }));
      await prisma.$disconnect();
      process.exit(1);
    });
}
