import { PrismaClient } from '../../generated/client';
import { GROUPS, LEDGERS, PERMISSIONS, ROLES, RULES, SERIES, SETTINGS, SLA } from './config';
import { INVOICE_TEMPLATE } from './templates';

const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

/**
 * Company configuration shared by the demo seed and the production bootstrap (SPEC §4.2, §6.5, §9.1):
 * roles and permissions, chart of accounts with posting rules, fiscal year and periods, number series,
 * effective-dated settings (statutory ones flagged needs_verification), tax rates, SLA and workflow
 * rules, approval matrix, units, item categories and the default invoice print template.
 */
export async function seedFoundation(prisma: PrismaClient, c: string, opts: { fyStart: string; demoSeriesStart?: boolean }) {
  const fyStart = opts.fyStart;
  // Roles & permissions
  for (const r of ROLES) {
    const role = await prisma.role.create({ data: { company_id: c, code: r.code, name: r.name, head_role: r.head ?? null } });
    const perms = PERMISSIONS[r.code] ?? {};
    const rows = Object.entries(perms).flatMap(([resource, actions]) => actions.map((action) => ({ role_id: role.id, resource, action, scope: r.code === 'owner' || r.code === 'system_admin' ? 'company' : 'plant' })));
    if (rows.length) await prisma.permission.createMany({ data: rows });
  }
  await prisma.field_permission.createMany({ data: ['sales', 'storekeeper', 'operator'].map((role_code) => ({ company_id: c, role_code, resource: 'item', field: 'standard_cost_paise', access: 'hidden' })) });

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
    await prisma.number_series.create({ data: { company_id: c, doc_type, prefix, separator, padding, include_fy, reset_rule, gap_free, current_value: opts.demoSeriesStart ? start : 0, current_fy: reset_rule === 'fiscal_year' ? `${fyYear}-${String((fyYear + 1) % 100).padStart(2, '0')}` : null } });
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

  // Default print template for tax invoices / credit notes (editable per customer, SPEC §5).
  await prisma.print_template.create({ data: { company_id: c, doc_type: 'invoice', name: 'Tax invoice (default)', is_default: true, html: INVOICE_TEMPLATE } });
  return { accounts, cats, fyYear };
}
