import * as argon2 from 'argon2';
import { computeGstinChecksum } from '@mahisys/domain';
import { PrismaClient } from '@prisma/client';
import { GROUPS, LEDGERS, PERMISSIONS, ROLES, RULES, SERIES, SETTINGS, SLA } from './config';

/**
 * Demo company used by all tests and by sales demos (SPEC §15).
 * All names and numbers are fictional sample data.
 */
export interface SeedResult {
  companyId: string;
  plantId: string;
  regId: string;
  warehouses: Record<string, string>;
  users: Record<string, string>; // role -> user id
  items: Record<string, string>; // code -> id
  customers: Record<string, string>;
  vendors: Record<string, string>;
  machines: Record<string, string>;
  workCentres: Record<string, string>;
  accounts: Record<string, string>; // key or code -> id
  password: string;
}

const gstin = (state: string, pan: string, entity = '1') => {
  const first14 = `${state}${pan}${entity}Z`;
  return first14 + computeGstinChecksum(first14);
};

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

export async function seedMasters(prisma: PrismaClient, opts: { password?: string; fyStart?: string } = {}): Promise<SeedResult> {
  const password = opts.password ?? 'mahisys123';
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  const fyStart = opts.fyStart ?? '2026-04-01';

  const company = await prisma.company.create({ data: { name: 'Precision Components Pvt Ltd', legal_name: 'Precision Components Private Limited', pan: 'AAACP1234C', cin: 'U29100PN2009PTC000000', einvoice_applicable: true } });
  const c = company.id;
  const reg = await prisma.gst_registration.create({ data: { company_id: c, gstin: gstin('27', 'AAACP1234C'), state_code: '27', state_name: 'Maharashtra', legal_name: company.legal_name, address: 'Plot 12, MIDC Phase II, Chakan', pincode: '410501', is_default: true } });
  const cal = await prisma.working_calendar.create({
    data: { company_id: c, name: 'Chakan Plant calendar', shifts: [{ code: 'A', start: '06:00', end: '14:30' }, { code: 'B', start: '14:30', end: '23:00' }], working_weekdays: [1, 2, 3, 4, 5, 6], holidays: ['2026-10-02', '2026-11-09', '2027-01-26'] },
  });
  const plant = await prisma.plant.create({ data: { company_id: c, gst_registration_id: reg.id, code: 'CHAKAN', name: 'Chakan Plant', working_calendar_id: cal.id, address: 'Chakan, Pune' } });
  const p = plant.id;
  await prisma.shift.createMany({ data: [{ company_id: c, plant_id: p, code: 'A', name: 'Shift A', start_time: '06:00', end_time: '14:30' }, { company_id: c, plant_id: p, code: 'B', name: 'Shift B', start_time: '14:30', end_time: '23:00' }] });

  const warehouses: Record<string, string> = {};
  for (const [code, name, kind, valued] of [
    ['STORES', 'Main Stores', 'stores', true], ['QC-HOLD', 'QC Hold', 'qc_hold', true], ['REJ', 'Rejected', 'rejected', true],
    ['WIP', 'Shop floor WIP', 'wip', true], ['FG', 'Finished Goods', 'fg', true], ['CUST', 'Customer-owned material', 'customer_owned', false],
  ] as Array<[string, string, string, boolean]>) {
    warehouses[code] = (await prisma.warehouse.create({ data: { company_id: c, plant_id: p, code, name, kind, is_valued: valued } })).id;
  }
  for (const b of ['A-01', 'A-02', 'B-01']) await prisma.bin.create({ data: { company_id: c, warehouse_id: warehouses.STORES, code: b } });

  // Roles & permissions
  for (const r of ROLES) {
    const role = await prisma.role.create({ data: { company_id: c, code: r.code, name: r.name, head_role: r.head ?? null } });
    const perms = PERMISSIONS[r.code] ?? {};
    const rows = Object.entries(perms).flatMap(([resource, actions]) => actions.map((action) => ({ role_id: role.id, resource, action, scope: r.code === 'owner' || r.code === 'system_admin' ? 'company' : 'plant' })));
    if (rows.length) await prisma.permission.createMany({ data: rows });
  }
  await prisma.field_permission.createMany({ data: ['sales', 'storekeeper', 'operator'].map((role_code) => ({ company_id: c, role_code, resource: 'item', field: 'standard_cost_paise', access: 'hidden' })) });

  // Users: one person per key role (the dashboard greets "Rahul").
  const people: Array<[string, string, string, string]> = [
    ['owner', 'Rahul Kulkarni', 'rahul@precision.example', '9000000001'], ['plant_head', 'Sanjay Patil', 'sanjay@precision.example', '9000000002'],
    ['sales', 'Neha Joshi', 'neha@precision.example', '9000000003'], ['sales_head', 'Amit Deshmukh', 'amit@precision.example', '9000000004'],
    ['design_engineering', 'Priya Kale', 'priya@precision.example', '9000000005'], ['planner', 'Vikas Shinde', 'vikas@precision.example', '9000000006'],
    ['purchase', 'Rohit Pawar', 'rohit@precision.example', '9000000007'], ['purchase_head', 'Meera Gokhale', 'meera@precision.example', '9000000008'],
    ['storekeeper', 'Ganesh More', 'ganesh@precision.example', '9000000009'], ['stores_head', 'Suresh Jadhav', 'suresh@precision.example', '9000000010'],
    ['production_supervisor', 'Prakash Gaikwad', 'prakash@precision.example', '9000000011'], ['operator', 'Ramesh Bhosale', 'ramesh@precision.example', '9000000012'],
    ['quality_inspector', 'Kavita Naik', 'kavita@precision.example', '9000000013'], ['quality_head', 'Deepak Mane', 'deepak@precision.example', '9000000014'],
    ['maintenance_technician', 'Sunil Kamble', 'sunil@precision.example', '9000000015'], ['maintenance_head', 'Anil Chavan', 'anil@precision.example', '9000000016'],
    ['tool_room', 'Mahesh Salunkhe', 'mahesh@precision.example', '9000000017'], ['dispatch_clerk', 'Pooja Sawant', 'pooja@precision.example', '9000000018'],
    ['accountant', 'Swati Kulkarni', 'swati@precision.example', '9000000019'], ['accounts_head', 'Nitin Apte', 'nitin@precision.example', '9000000020'],
    ['hr_admin', 'Seema Bhide', 'seema@precision.example', '9000000021'], ['security_gate', 'Balu Shinde', 'balu@precision.example', '9000000022'],
    ['system_admin', 'Admin', 'admin@precision.example', '9000000023'],
  ];
  const users: Record<string, string> = {};
  for (const [role, name, email, mobile] of people) {
    const u = await prisma.user.create({ data: { company_id: c, name, email, mobile, password_hash: hash, locale: role === 'operator' ? 'mr' : 'en', role_assignments: { create: [{ company_id: c, role_code: role, plant_id: role === 'owner' || role === 'system_admin' ? null : p }] } } });
    users[role] = u.id;
  }
  // Shift roster: inspector on shift A with backup quality head; operator both shifts.
  await prisma.roster.createMany({
    data: [
      { company_id: c, plant_id: p, role_code: 'quality_inspector', shift_code: 'A', user_id: users.quality_inspector, backup_user_id: users.quality_head, valid_from: D(fyStart) },
      { company_id: c, plant_id: p, role_code: 'maintenance_technician', shift_code: null, user_id: users.maintenance_technician, backup_user_id: users.maintenance_head, valid_from: D(fyStart) },
    ],
  });

  // Chart of accounts and posting rules
  const groupIds: Record<string, string> = {};
  for (const [i, [code, name, nature, parent, gp]] of GROUPS.entries()) {
    groupIds[code] = (await prisma.account_group.create({ data: { company_id: c, code, name, nature, parent_id: parent ? groupIds[parent] : null, is_gross_profit: gp, sort_order: i } })).id;
  }
  const accounts: Record<string, string> = {};
  for (const [code, name, group, key, control, bank] of LEDGERS) {
    const a = await prisma.ledger_account.create({ data: { company_id: c, code, name, group_id: groupIds[group], key, is_control: control, is_bank: bank } });
    accounts[code] = a.id;
    if (key) {
      accounts[key] = a.id;
      await prisma.posting_rule.create({ data: { company_id: c, account_key: key, account_id: a.id } });
    }
  }
  await prisma.bank_account.create({ data: { company_id: c, ledger_account_id: accounts.bank, bank_name: 'HDFC Bank', account_no_masked: 'XXXXXX4521', ifsc: 'HDFC0000123' } });
  await prisma.cost_centre.createMany({ data: [{ company_id: c, code: 'MACH', name: 'Machining' }, { company_id: c, code: 'ADMIN', name: 'Administration' }] });

  // Fiscal year and monthly periods
  const fyYear = Number(fyStart.slice(0, 4));
  await prisma.fiscal_year.create({ data: { company_id: c, code: `${fyYear}-${String((fyYear + 1) % 100).padStart(2, '0')}`, start_date: D(fyStart), end_date: D(`${fyYear + 1}-03-31`) } });
  for (let m = 0; m < 12; m++) {
    const y = fyYear + (m >= 9 ? 1 : 0);
    const mon = ((m + 3) % 12) + 1;
    const start = new Date(Date.UTC(y, mon - 1, 1));
    const end = new Date(Date.UTC(y, mon, 0));
    await prisma.accounting_period.create({ data: { company_id: c, start_date: start, end_date: end } });
  }

  for (const [doc_type, prefix, separator, padding, include_fy, reset_rule, gap_free, start] of SERIES) {
    await prisma.number_series.create({ data: { company_id: c, doc_type, prefix, separator, padding, include_fy, reset_rule, gap_free, current_value: start, current_fy: reset_rule === 'fiscal_year' ? `${fyYear}-${String((fyYear + 1) % 100).padStart(2, '0')}` : null } });
  }
  for (const [key, value, nv, note] of SETTINGS) {
    await prisma.setting.create({ data: { company_id: c, key, value: value as any, effective_from: D('2020-04-01'), needs_verification: nv, note } });
  }
  await prisma.tax_rate.createMany({ data: [5, 12, 18, 28].map((r) => ({ company_id: c, code: `GST${r}`, gst_percent: r, effective_from: D('2017-07-01') })) });

  for (const s of SLA) {
    await prisma.sla_rule.create({
      data: {
        company_id: c, task_type: s.task_type, due_after_minutes: s.due, calendar: s.calendar ?? 'working', reminder_offsets: s.reminders ?? [],
        overdue_repeat_minutes: s.repeat ?? 240, escalation_steps: (s.esc ?? []).map(([after_minutes, to_role]) => ({ after_minutes, to_role })),
        channels: s.channels ?? ['whatsapp', 'app'], critical: s.critical ?? false,
      },
    });
  }
  for (const [key, name, trigger_event, conditions, actions] of RULES) {
    await prisma.workflow_rule.create({ data: { company_id: c, key, name, trigger_event, conditions, actions: JSON.parse(JSON.stringify(actions)) } });
  }
  // Approval matrix (paise): indents and POs by value band.
  await prisma.approval_rule.createMany({
    data: [
      { company_id: c, doc_type: 'indent', min_paise: 0n, max_paise: 5000000n, approver_roles: [] },
      { company_id: c, doc_type: 'indent', min_paise: 5000001n, max_paise: 50000000n, approver_roles: ['purchase_head'] },
      { company_id: c, doc_type: 'indent', min_paise: 50000001n, max_paise: null, approver_roles: ['purchase_head', 'plant_head'] },
      { company_id: c, doc_type: 'purchase_order', min_paise: 0n, max_paise: 10000000n, approver_roles: ['purchase_head'] },
      { company_id: c, doc_type: 'purchase_order', min_paise: 10000001n, max_paise: null, approver_roles: ['purchase_head', 'owner'] },
    ],
  });

  // Masters
  for (const [code, name, decimals] of [['NOS', 'Numbers', 0], ['KGS', 'Kilograms', 3], ['MTR', 'Metres', 2], ['SET', 'Set', 0]] as Array<[string, string, number]>) {
    await prisma.uom.create({ data: { company_id: c, code, name, decimals } });
  }
  const cats: Record<string, string> = {};
  for (const [code, name, key] of [['RM', 'Raw material', 'inventory_raw'], ['BO', 'Bought-out', 'inventory_bought_out'], ['FG', 'Finished goods', 'inventory_fg'], ['SF', 'Semi-finished', 'inventory_fg'], ['PKG', 'Packing', 'inventory_bought_out']]) {
    cats[code] = (await prisma.item_category.create({ data: { company_id: c, code, name, inventory_account_key: key } })).id;
  }
  const workCentres: Record<string, string> = {};
  for (const [code, name, rate, labour, outside] of [
    ['SAW', 'Sawing', 45000, 20000, false], ['CNC', 'CNC Turning', 90000, 25000, false], ['VMC', 'VMC Machining', 110000, 25000, false],
    ['PRESS', 'Press Shop', 60000, 20000, false], ['GRIND', 'Grinding', 70000, 22000, false], ['DRILL', 'Drilling', 40000, 20000, false],
    ['PLATING', 'Zinc Plating (outside)', 0, 0, true], ['FINAL', 'Final Inspection', 30000, 25000, false],
  ] as Array<[string, string, number, number, boolean]>) {
    workCentres[code] = (await prisma.work_centre.create({ data: { company_id: c, plant_id: p, code, name, hourly_rate_paise: BigInt(rate), labour_rate_paise: BigInt(labour), is_outside: outside } })).id;
  }
  const machines: Record<string, string> = {};
  for (const [code, name, wc] of [['CNC-1', 'CNC Lathe 1', 'CNC'], ['CNC-2', 'CNC Lathe 2', 'CNC'], ['VMC-3', 'VMC 3', 'VMC'], ['VMC-4', 'VMC 4', 'VMC'], ['Press-2', 'Power Press 2', 'PRESS'], ['Grinder-1', 'Cylindrical Grinder 1', 'GRIND'], ['BS-1', 'Bandsaw BS-1', 'SAW'], ['D-2', 'Radial Drill D-2', 'DRILL'], ['QC-1', 'Final inspection bench', 'FINAL']]) {
    machines[code] = (await prisma.machine.create({ data: { company_id: c, plant_id: p, work_centre_id: workCentres[wc], code, name } })).id;
  }

  const items: Record<string, string> = {};
  const item = async (code: string, name: string, type: string, cat: string, uom: string, hsn: string, extra: Record<string, unknown> = {}) => {
    items[code] = (await prisma.item.create({ data: { company_id: c, code, name, type, category_id: cats[cat], uom, hsn, ...extra } as any })).id;
  };
  await item('FA-80', 'Flange assembly 80NB', 'finished', 'FG', 'NOS', '84819090', { make_or_buy: 'make', lead_time_days: 2, standard_cost_paise: 120000n, inspection_required: true });
  await item('FB-80', 'Flange body 80NB', 'semi_finished', 'SF', 'NOS', '73079990', { make_or_buy: 'make', lead_time_days: 5, standard_cost_paise: 80000n, inspection_required: false });
  await item('EN8-110', 'EN8 round bar 110 dia', 'raw', 'RM', 'KGS', '72142090', { make_or_buy: 'buy', lead_time_days: 7, last_purchase_rate_paise: 7200n, inspection_required: true, tracking: 'heat', reorder_level: 500, max_qty: 3000 });
  await item('STUD-M16', 'Stud M16 x 60', 'bought_out', 'BO', 'NOS', '73181500', { make_or_buy: 'buy', lead_time_days: 5, last_purchase_rate_paise: 1800n });
  await item('GSK-80', 'Gasket spiral wound 80NB', 'bought_out', 'BO', 'NOS', '84841010', { make_or_buy: 'buy', lead_time_days: 7, last_purchase_rate_paise: 9500n });
  await item('BOX-80', 'Packing box 80NB', 'bought_out', 'PKG', 'NOS', '48191010', { make_or_buy: 'buy', lead_time_days: 3, last_purchase_rate_paise: 3500n });
  await item('IC-316', 'Impeller casing SS316', 'finished', 'FG', 'NOS', '84139190', { make_or_buy: 'make', lead_time_days: 10, standard_cost_paise: 650000n, inspection_required: true });
  await item('GB-01', 'Gear blank', 'finished', 'FG', 'NOS', '84834000', { make_or_buy: 'make', lead_time_days: 4, standard_cost_paise: 45000n });
  await item('SH-01', 'Shaft', 'finished', 'FG', 'NOS', '84833000', { make_or_buy: 'make', lead_time_days: 4, standard_cost_paise: 38000n });
  await item('HS-01', 'Housing', 'finished', 'FG', 'NOS', '84839000', { make_or_buy: 'make', lead_time_days: 6, standard_cost_paise: 90000n });
  await item('BR-01', 'Bracket', 'finished', 'FG', 'NOS', '73269099', { make_or_buy: 'make', lead_time_days: 3, standard_cost_paise: 12000n });
  await item('CAST-IC', 'Casting SS316 impeller casing', 'raw', 'RM', 'KGS', '73259999', { make_or_buy: 'buy', lead_time_days: 21, last_purchase_rate_paise: 42000n, inspection_required: true, tracking: 'heat' });

  // BOM: FA-80 = FB-80 + 4 studs + gasket + box; FB-80 = 6.2 kg EN8 (5% scrap)
  await prisma.bom.create({ data: { company_id: c, item_id: items['FA-80'], status: 'released', lines: { create: [
    { child_item_id: items['FB-80'], qty: 1, uom: 'NOS', line_kind: 'made' },
    { child_item_id: items['STUD-M16'], qty: 4, uom: 'NOS', line_kind: 'bought' },
    { child_item_id: items['GSK-80'], qty: 1, uom: 'NOS', line_kind: 'bought' },
    { child_item_id: items['BOX-80'], qty: 1, uom: 'NOS', line_kind: 'bought' },
  ] } } });
  await prisma.bom.create({ data: { company_id: c, item_id: items['FB-80'], status: 'released', lines: { create: [{ child_item_id: items['EN8-110'], qty: 6.2, uom: 'KGS', scrap_percent: 5, line_kind: 'bought', operation_seq: 10 }] } } });

  // Vendors / customers (fictional, as in the screens)
  const vendors: Record<string, string> = {};
  for (const [code, name, state, msme, pan, wa, tds] of [
    ['HALVORA', 'Halvora Steels', '27', null, 'AABCH1111H', '9100000001', null], ['QUORRA', 'Quorra Castings', '27', 'small', 'AABCQ2222Q', '9100000002', null],
    ['BRIXEL', 'Brixel Platers', '27', 'micro', 'AABFB3333B', '9100000003', '194C'], ['ZENTIQ', 'Zentiq Fasteners', '24', null, 'AABCZ4444Z', '9100000004', null],
    ['MIVON', 'Mivon Heat Treat', '27', 'micro', 'AABFM5555M', '9100000005', '194C'],
  ] as Array<[string, string, string, string | null, string, string, string | null]>) {
    vendors[code] = (await prisma.vendor.create({ data: { company_id: c, code, name, state_code: state, gstin: gstin(state, pan), pan, msme_category: msme, udyam_no: msme ? `UDYAM-MH-26-00${code.length}1234` : null, whatsapp: wa, agreed_credit_days: msme ? 30 : 45, tds_section: tds, email: `${code.toLowerCase()}@vendor.example` } })).id;
  }
  const customers: Record<string, string> = {};
  for (const [code, name, state, pan, limit, wa] of [
    ['NORVEX', 'Norvex Pumps', '27', 'AABCN6666N', 50000000n, '9200000001'], ['TARKON', 'Tarkon Tractors', '29', 'AABCT7777T', 20000000n, '9200000002'],
  ] as Array<[string, string, string, string, bigint, string]>) {
    customers[code] = (await prisma.customer.create({ data: { company_id: c, code, name, state_code: state, gstin: gstin(state, pan), billing_address: `${name}, Industrial Area`, pincode: state === '27' ? '411019' : '560058', credit_limit_paise: limit, credit_days: 45, whatsapp: wa, email: `${code.toLowerCase()}@customer.example` } })).id;
  }
  await prisma.customer_item_map.create({ data: { company_id: c, customer_id: customers.NORVEX, item_id: items['FA-80'], customer_part_no: 'NVX-FL-80-01' } });
  await prisma.transporter.create({ data: { company_id: c, code: 'VRL', name: 'Sahyadri Roadlines', whatsapp: '9300000001' } });

  // Routing: FB-80 10 Sawing, 20 CNC turning, 30 VMC drilling, 40 Zinc plating (outside), 50 Final inspection
  await prisma.routing.create({ data: { company_id: c, item_id: items['FB-80'], operations: { create: [
    { seq: 10, name: 'Sawing', work_centre_id: workCentres.SAW, setup_minutes: 10, cycle_minutes: 2 },
    { seq: 20, name: 'CNC turning', work_centre_id: workCentres.CNC, setup_minutes: 45, cycle_minutes: 6 },
    { seq: 30, name: 'VMC drilling', work_centre_id: workCentres.VMC, setup_minutes: 30, cycle_minutes: 4 },
    { seq: 40, name: 'Zinc plating', work_centre_id: workCentres.PLATING, is_outside: true, jobwork_vendor_id: vendors.BRIXEL, jobwork_rate_paise: 1800n },
    { seq: 50, name: 'Final inspection', work_centre_id: workCentres.FINAL, cycle_minutes: 1, is_inspection_point: true },
  ] } } });
  await prisma.routing.create({ data: { company_id: c, item_id: items['FA-80'], operations: { create: [{ seq: 10, name: 'Assembly', work_centre_id: workCentres.FINAL, setup_minutes: 5, cycle_minutes: 3 }] } } });
  // Rate contract: studs auto-PO with no human step
  await prisma.price_list.create({ data: { company_id: c, party_type: 'vendor', party_id: vendors.ZENTIQ, item_id: items['STUD-M16'], rate_paise: 1750n, valid_from: D('2026-04-01'), is_rate_contract: true } });
  await prisma.price_list.create({ data: { company_id: c, party_type: 'vendor', party_id: vendors.ZENTIQ, item_id: items['BOX-80'], rate_paise: 3400n, valid_from: D('2026-04-01'), is_rate_contract: true } });

  const drawing = await prisma.drawing.create({ data: { company_id: c, item_id: items['FB-80'], number: 'DRG-FB-80', title: 'Flange body 80NB', revisions: { create: [{ revision: 'B', status: 'released', released_at: D('2026-06-01') }] } } });
  void drawing;
  const plan = await prisma.inspection_plan.create({ data: { company_id: c, item_id: items['EN8-110'], stage: 'incoming', chars: { create: [{ parameter: 'Diameter', nominal: 110, lower_tol: 0.5, upper_tol: 1.0, unit: 'mm', gauge_type: 'Vernier' }, { parameter: 'Hardness', nominal: 220, lower_tol: 20, upper_tol: 30, unit: 'HB', method: 'Brinell' }] } } });
  void plan;
  await prisma.instrument.createMany({ data: [{ company_id: c, code: 'VC-01', name: 'Vernier caliper 300 mm', calibration_due: D('2027-03-31') }, { company_id: c, code: 'HT-01', name: 'Brinell hardness tester', calibration_due: D('2026-11-15') }] });
  await prisma.tool.create({ data: { company_id: c, code: 'INS-CNMG', name: 'CNMG insert set', kind: 'tool', life_limit: 1200, life_unit: 'pieces' } });
  await prisma.pm_schedule.create({ data: { company_id: c, machine_id: machines['VMC-3'], name: 'Monthly spindle and lubrication check', basis: 'calendar', interval_days: 30, next_due: D('2026-12-04'), duration_minutes: 180, checklist: ['Spindle runout', 'Way lube level', 'Coolant concentration'] } });
  await prisma.statutory_calendar_item.createMany({ data: [
    { company_id: c, name: 'GSTR-1 (November)', category: 'gst', due_date: D('2026-12-11'), owner_role: 'accountant' },
    { company_id: c, name: 'GSTR-3B (November)', category: 'gst', due_date: D('2026-12-20'), owner_role: 'accountant' },
    { company_id: c, name: 'TDS deposit (November)', category: 'tds', due_date: D('2026-12-07'), owner_role: 'accountant' },
  ] });
  await prisma.licence.createMany({ data: [{ company_id: c, name: 'Factory licence', number: 'FL/PUNE/2024/1182', expiry_date: D('2027-03-31'), owner_role: 'hr_admin' }, { company_id: c, name: 'Pollution consent to operate', expiry_date: D('2027-01-15'), owner_role: 'plant_head' }] });
  await prisma.print_template.create({
    data: {
      company_id: c, doc_type: 'invoice', name: 'Tax invoice (default)', is_default: true,
      html: '<h1>Tax Invoice {{doc_no}}</h1><p>{{customer.name}}</p>{{#if irn}}<p>IRN {{irn}}</p>{{/if}}<table>{{#each lines}}<tr><td>{{@index}}</td><td>{{description}}</td><td>{{hsn}}</td><td>{{qty}}</td><td>{{rate}}</td></tr>{{/each}}</table>',
    },
  });
  // Demo custom field (SPEC §5) on sales orders
  await prisma.field_definition.create({ data: { company_id: c, entity_type: 'customer', key: 'industry', label: 'Industry', type: 'dropdown', options: { values: ['Pumps', 'Tractors', 'Auto', 'Other'] } } });

  return { companyId: c, plantId: p, regId: reg.id, warehouses, users, items, customers, vendors, machines, workCentres, accounts, password };
}
