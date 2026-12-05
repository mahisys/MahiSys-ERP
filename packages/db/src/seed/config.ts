/**
 * Seed configuration data: roles, permissions, chart of accounts, number series, settings,
 * SLA rules and workflow rules (SPEC §4.2, §6.5, §9.1). Every value is editable after seeding.
 * Statutory values carry needs_verification = true (SPEC §19).
 */

export const ROLES: Array<{ code: string; name: string; head?: string }> = [
  { code: 'owner', name: 'Owner / Director' },
  { code: 'plant_head', name: 'Plant Head', head: 'owner' },
  { code: 'sales', name: 'Sales', head: 'sales_head' },
  { code: 'sales_head', name: 'Sales Head', head: 'owner' },
  { code: 'design_engineering', name: 'Design / Engineering', head: 'plant_head' },
  { code: 'planner', name: 'Planner (PPC)', head: 'plant_head' },
  { code: 'purchase', name: 'Purchase Officer', head: 'purchase_head' },
  { code: 'purchase_head', name: 'Purchase Head', head: 'plant_head' },
  { code: 'storekeeper', name: 'Storekeeper', head: 'stores_head' },
  { code: 'stores_head', name: 'Stores Head', head: 'plant_head' },
  { code: 'production_supervisor', name: 'Production Supervisor', head: 'plant_head' },
  { code: 'operator', name: 'Operator', head: 'production_supervisor' },
  { code: 'quality_inspector', name: 'Quality Inspector', head: 'quality_head' },
  { code: 'quality_head', name: 'Quality Head', head: 'plant_head' },
  { code: 'maintenance_technician', name: 'Maintenance Technician', head: 'maintenance_head' },
  { code: 'maintenance_head', name: 'Maintenance Head', head: 'plant_head' },
  { code: 'tool_room', name: 'Tool Room', head: 'production_supervisor' },
  { code: 'dispatch_clerk', name: 'Dispatch Clerk', head: 'plant_head' },
  { code: 'accountant', name: 'Accountant', head: 'accounts_head' },
  { code: 'accounts_head', name: 'Accounts Head', head: 'owner' },
  { code: 'hr_admin', name: 'HR / Admin', head: 'owner' },
  { code: 'security_gate', name: 'Security Gate', head: 'stores_head' },
  { code: 'system_admin', name: 'System Admin' },
  { code: 'customer', name: 'Customer (portal)' },
  { code: 'vendor', name: 'Vendor (portal)' },
];

const ALL = ['view', 'create', 'edit', 'approve', 'cancel', 'export', 'print'];
const VIEW = ['view'];
const RW = ['view', 'create', 'edit'];

/** role -> resource -> actions. '*' resource = everything. Scope 'plant' unless noted. */
export const PERMISSIONS: Record<string, Record<string, string[]>> = {
  owner: { '*': [...ALL, 'view_cost', 'print_without_irn'] },
  system_admin: { '*': [...ALL, 'view_cost'] },
  plant_head: { report: ['view', 'create'],
    '*': VIEW, work_order: ALL, job_card: ALL, schedule: ALL, mrp_run: ALL, breakdown_ticket: ALL, ncr: ALL, inspection: RW, indent: ALL, purchase_order: [...VIEW, 'approve'],
    dashboard: VIEW, item: [...VIEW, 'view_cost'], ecn: [...VIEW, 'approve'],
  },
  sales: { complaint: RW, customer: RW, enquiry: RW, quotation: RW, cost_sheet: RW, sales_order: RW, item: VIEW, invoice: VIEW, dashboard: VIEW, work_order: VIEW, stock: VIEW },
  sales_head: { report: ['view', 'create'], complaint: ALL, customer: ALL, enquiry: ALL, quotation: ALL, cost_sheet: ALL, sales_order: ALL, item: [...VIEW, 'view_cost'], invoice: VIEW, dashboard: VIEW, work_order: VIEW, stock: VIEW },
  design_engineering: { item: [...ALL, 'view_cost'], bom: ALL, routing: ALL, drawing: ALL, ecn: ALL, work_centre: RW, machine: VIEW, tool: RW, enquiry: VIEW },
  planner: { report: ['view', 'create'], mrp_run: ALL, schedule: ALL, work_order: ALL, job_card: VIEW, item: VIEW, bom: VIEW, routing: VIEW, stock: VIEW, indent: RW, sales_order: VIEW, machine: VIEW, work_centre: VIEW, dashboard: VIEW },
  purchase: { indent: RW, purchase_order: RW, vendor: RW, item: VIEW, grn: VIEW, stock: VIEW, vendor_bill: VIEW, ncr: [...VIEW, 'approve'], jobwork_challan: ALL, transporter: RW },
  purchase_head: { report: ['view', 'create'], indent: ALL, purchase_order: ALL, vendor: ALL, item: [...VIEW, 'view_cost'], grn: VIEW, stock: VIEW, vendor_bill: VIEW, ncr: ALL, jobwork_challan: ALL, transporter: ALL },
  storekeeper: { gate_entry: RW, grn: RW, material_issue: RW, stock_transfer: RW, cycle_count: RW, stock: VIEW, item: VIEW, warehouse: VIEW, work_order: VIEW, jobwork_challan: RW, purchase_order: VIEW },
  stores_head: { report: ['view', 'create'], gate_entry: ALL, grn: ALL, material_issue: ALL, stock_transfer: ALL, cycle_count: ALL, stock: ALL, item: VIEW, warehouse: ALL, work_order: VIEW, jobwork_challan: ALL, purchase_order: VIEW },
  production_supervisor: { work_order: [...RW, 'approve'], job_card: ALL, schedule: VIEW, breakdown_ticket: RW, stock: VIEW, item: VIEW, machine: VIEW, dashboard: VIEW },
  operator: { job_card: ['view', 'edit'], breakdown_ticket: ['view', 'create'] },
  quality_inspector: { complaint: VIEW, inspection: RW, ncr: RW, instrument: VIEW, item: VIEW, grn: VIEW, work_order: VIEW, stock: VIEW },
  quality_head: { report: ['view', 'create'], complaint: ALL, inspection: ALL, ncr: ALL, instrument: ALL, item: VIEW, grn: VIEW, work_order: VIEW, stock: VIEW },
  maintenance_technician: { breakdown_ticket: RW, pm_schedule: RW, machine: VIEW, tool: VIEW },
  maintenance_head: { report: ['view', 'create'], breakdown_ticket: ALL, pm_schedule: ALL, machine: ALL, tool: ALL },
  tool_room: { tool: RW, machine: VIEW },
  dispatch_clerk: { invoice: [...RW, 'print'], sales_order: VIEW, stock: VIEW, transporter: RW, customer: VIEW },
  accountant: { credit_note: RW, voucher: RW, ledger_account: VIEW, vendor_bill: RW, payment: RW, invoice: [...VIEW, 'edit', 'export', 'print'], accounting_period: VIEW, job_cost: VIEW, compliance: RW, customer: VIEW, vendor: VIEW },
  accounts_head: { report: ['view', 'create'], credit_note: ALL, voucher: ALL, ledger_account: ALL, vendor_bill: ALL, payment: ALL, invoice: ALL, accounting_period: ALL, job_cost: VIEW, compliance: ALL, sales_order: [...VIEW, 'approve'], customer: [...VIEW, 'view_cost'], vendor: VIEW, dashboard: VIEW },
  hr_admin: { compliance: RW },
  security_gate: { gate_entry: ['view', 'create'] },
  customer: {},
  vendor: {},
};

/** Groups: [code, name, nature, parentCode, is_gross_profit] */
export const GROUPS: Array<[string, string, string, string | null, boolean]> = [
  ['A', 'Assets', 'asset', null, false],
  ['A-CA', 'Current Assets', 'asset', 'A', false],
  ['A-INV', 'Stock-in-hand', 'asset', 'A-CA', false],
  ['A-DR', 'Sundry Debtors', 'asset', 'A-CA', false],
  ['A-BANK', 'Bank Accounts', 'asset', 'A-CA', false],
  ['A-TAX', 'Duties & Taxes (Input)', 'asset', 'A-CA', false],
  ['A-LA', 'Loans & Advances', 'asset', 'A-CA', false],
  ['A-FA', 'Fixed Assets', 'asset', 'A', false],
  ['L', 'Liabilities', 'liability', null, false],
  ['L-CL', 'Current Liabilities', 'liability', 'L', false],
  ['L-CR', 'Sundry Creditors', 'liability', 'L-CL', false],
  ['L-TAX', 'Duties & Taxes (Output)', 'liability', 'L-CL', false],
  ['L-PROV', 'Provisions', 'liability', 'L-CL', false],
  ['E', 'Capital & Reserves', 'equity', null, false],
  ['E-CAP', 'Capital Account', 'equity', 'E', false],
  ['E-RES', 'Reserves & Surplus', 'equity', 'E', false],
  ['I', 'Income', 'income', null, false],
  ['I-SALES', 'Sales Accounts', 'income', 'I', true],
  ['I-IND', 'Indirect Income', 'income', 'I', false],
  ['X', 'Expenses', 'expense', null, false],
  ['X-DIR', 'Direct Expenses', 'expense', 'X', true],
  ['X-IND', 'Indirect Expenses', 'expense', 'X', false],
];

/** Ledgers: [code, name, groupCode, posting key | null, isControl, isBank] */
export const LEDGERS: Array<[string, string, string, string | null, boolean, boolean]> = [
  ['1101', 'Raw Material Inventory', 'A-INV', 'inventory_raw', false, false],
  ['1102', 'Bought-out Inventory', 'A-INV', 'inventory_bought_out', false, false],
  ['1103', 'Finished Goods Inventory', 'A-INV', 'inventory_fg', false, false],
  ['1104', 'Scrap Inventory', 'A-INV', 'inventory_scrap', false, false],
  ['1110', 'Work in Progress', 'A-INV', 'wip', false, false],
  ['1111', 'WIP - Job Work', 'A-INV', 'wip_jobwork', false, false],
  ['1201', 'Trade Receivables (control)', 'A-DR', 'customer_receivable', true, false],
  ['1202', 'Inter-unit Receivable', 'A-DR', 'inter_unit_receivable', false, false],
  ['1301', 'Bank Account (Current)', 'A-BANK', 'bank', false, true],
  ['1401', 'CGST Input', 'A-TAX', 'gst_input_cgst', false, false],
  ['1402', 'SGST Input', 'A-TAX', 'gst_input_sgst', false, false],
  ['1403', 'IGST Input', 'A-TAX', 'gst_input_igst', false, false],
  ['1404', 'Cess Input', 'A-TAX', 'gst_input_cess', false, false],
  ['1405', 'TDS Receivable', 'A-LA', 'tds_receivable', false, false],
  ['1501', 'Plant & Machinery', 'A-FA', null, false, false],
  ['2101', 'Trade Payables (control)', 'L-CR', 'vendor_payable', true, false],
  ['2102', 'Inter-unit Payable', 'L-CR', 'inter_unit_payable', false, false],
  ['2103', 'Goods Received Not Invoiced', 'L-CL', 'grni', false, false],
  ['2201', 'CGST Output', 'L-TAX', 'gst_output_cgst', false, false],
  ['2202', 'SGST Output', 'L-TAX', 'gst_output_sgst', false, false],
  ['2203', 'IGST Output', 'L-TAX', 'gst_output_igst', false, false],
  ['2204', 'Cess Output', 'L-TAX', 'gst_output_cess', false, false],
  ['2205', 'TDS Payable', 'L-TAX', 'tds_payable', false, false],
  ['3101', "Proprietors' Capital", 'E-CAP', null, false, false],
  ['3201', 'Retained Earnings', 'E-RES', 'opening_balance', false, false],
  ['4101', 'Sales - Manufactured Goods', 'I-SALES', 'sales', false, false],
  ['4102', 'Sales Returns', 'I-SALES', 'sales_return', false, false],
  ['4103', 'Stock Transfer Sales', 'I-SALES', 'stock_transfer_sales', false, false],
  ['4201', 'Production Overhead Absorbed', 'I-IND', 'production_overhead_absorbed', false, false],
  ['4202', 'Round Off', 'I-IND', 'round_off', false, false],
  ['5101', 'Cost of Goods Sold', 'X-DIR', 'cogs', false, false],
  ['5102', 'Purchase Price Variance', 'X-DIR', 'purchase_price_variance', false, false],
  ['5103', 'Production Variance', 'X-DIR', 'production_variance', false, false],
  ['5104', 'Scrap and Rework Loss', 'X-DIR', 'scrap_loss', false, false],
  ['5105', 'Stock Adjustment', 'X-DIR', 'stock_adjustment', false, false],
  ['5106', 'Stock Transfer Cost', 'X-DIR', 'stock_transfer_cost', false, false],
  ['5201', 'Factory Wages', 'X-IND', null, false, false],
  ['5202', 'Power and Fuel', 'X-IND', null, false, false],
];

/** [doc_type, prefix, separator, padding, include_fy, reset_rule, gap_free, start] */
export const SERIES: Array<[string, string, string, number, boolean, string, boolean, number]> = [
  ['enquiry', 'ENQ', '-', 4, false, 'never', false, 0],
  ['quotation', 'QT', '-', 4, false, 'never', false, 1500],
  ['sales_order', 'SO', '-', 4, false, 'never', false, 2283],
  ['indent', 'IND', '-', 4, false, 'never', false, 900],
  ['rfq', 'RFQ', '-', 4, false, 'never', false, 0],
  ['purchase_order', 'PO', '-', 4, false, 'never', false, 3319],
  ['gate_entry', 'GE', '-', 5, false, 'never', false, 0],
  ['grn', 'GRN', '-', 4, false, 'never', false, 4400],
  ['material_issue', 'MI', '-', 4, false, 'never', false, 0],
  ['stock_transfer', 'ST', '-', 4, false, 'never', false, 0],
  ['cycle_count', 'CC', '-', 4, false, 'never', false, 0],
  ['work_order', 'WO', '-', 4, false, 'never', false, 1041],
  ['job_card', 'JOB', '-', 5, false, 'never', false, 0],
  ['jobwork_challan', 'JC', '-', 4, false, 'never', false, 610],
  ['jobwork_receipt', 'JR', '-', 4, false, 'never', false, 0],
  ['inspection', 'IR', '-', 5, false, 'never', false, 0],
  ['ncr', 'NCR', '-', 4, false, 'never', false, 192],
  ['ecn', 'ECN', '-', 3, false, 'never', false, 0],
  ['breakdown_ticket', 'BD', '-', 4, false, 'never', false, 0],
  ['invoice', 'INV', '/', 5, true, 'fiscal_year', true, 1126],
  ['vendor_bill', 'VB', '-', 5, false, 'never', false, 0],
  ['credit_note', 'CRN', '/', 5, true, 'fiscal_year', true, 0],
  ['debit_note', 'DBN', '-', 5, false, 'never', false, 0],
  ['complaint', 'CMP', '-', 4, false, 'never', false, 0],
  ['capa', 'CAPA', '-', 4, false, 'never', false, 0],
  ['payment', 'PAY', '-', 5, false, 'never', false, 0],
  ['receipt', 'RCT', '-', 5, false, 'never', false, 0],
  ['voucher_journal', 'JV', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_sales', 'SV', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_purchase', 'PV', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_receipt', 'RV', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_payment', 'BP', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_contra', 'CV', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_debit_note', 'DN', '/', 5, true, 'fiscal_year', true, 0],
  ['voucher_credit_note', 'CN', '/', 5, true, 'fiscal_year', true, 0],
];

/** Settings: [key, value, needs_verification, note] */
export const SETTINGS: Array<[string, unknown, boolean, string]> = [
  ['msme.payment_limit_days', { without_agreement_days: 15, with_agreement_days: 45 }, true, 'MSMED Act s.15'],
  ['gst.einvoice', { max_age_days: 30, hsn_min_length: 6, timeout_ms: 5000 }, true, 'Reporting window and HSN digits depend on turnover'],
  ['gst.einvoice_turnover_threshold_paise', '50000000000', true, 'Applicability threshold'],
  ['gst.einvoice_cancel_window_hours', 24, true, ''],
  ['gst.eway_threshold_paise', '5000000', true, 'Varies by state for intra-state movement'],
  ['gst.eway_km_per_day', 200, true, ''],
  ['gst.jobwork_return_limit_years', { inputs_years: 1, capital_goods_years: 3 }, true, 'Section 143 CGST Act'],
  ['gst.jobwork_rate_percent', 12, true, 'Job-work service rate'],
  ['tds.section.194C', { rate_percent: 2, threshold_single_paise: '3000000', threshold_aggregate_paise: '10000000', no_pan_rate_percent: 20 }, true, 'Contractors (company)'],
  ['tds.section.194Q', { rate_percent: 0.1, threshold_aggregate_paise: '500000000', no_pan_rate_percent: 5 }, true, 'Purchase of goods'],
  ['stores.grn_excess_tolerance_percent', 5, false, ''],
  ['purchase.three_way_tolerance_percent', { qty: 2, rate: 0.5 }, false, ''],
  ['purchase.rate_difference_to', 'purchase_price_variance', false, ''],
  ['sales.po_compare_tolerance', { rate_percent: 0, qty_percent: 0, delivery_days: 0 }, false, ''],
  ['costing.defaults', { overhead_percent: 10, margin_percent: 15, packing_per_unit_paise: '1500', freight_per_unit_paise: '1000' }, false, ''],
  ['costing.margin_floor_percent', 8, false, ''],
  ['print.jurisdiction', 'Pune', false, 'Court jurisdiction printed on invoices'],
  ['quality.repeat_defect', { threshold: 3, window_days: 90 }, false, ''],
];

export interface SlaSeed {
  task_type: string;
  due: number;
  calendar?: 'working' | 'clock';
  reminders?: number[];
  repeat?: number;
  esc?: Array<[number, string]>;
  channels?: string[];
  critical?: boolean;
}

const H = 60;
const D = 1440;

export const SLA: SlaSeed[] = [
  { task_type: 'enquiry_quote', due: 24 * H, reminders: [4 * H], esc: [[0, 'sales_head'], [8 * H, 'owner']] },
  { task_type: 'quote_followup', due: 14 * D, calendar: 'clock', reminders: [11 * D, 7 * D], repeat: 7 * D, esc: [[0, 'sales_head']] },
  { task_type: 'po_mismatch', due: 4 * H, esc: [[0, 'sales_head']] },
  { task_type: 'approval', due: 8 * H, reminders: [2 * H], esc: [[0, 'plant_head']] },
  { task_type: 'delivery_at_risk', due: 6 * H, esc: [[0, 'plant_head'], [4 * H, 'owner']] },
  { task_type: 'po_acknowledgement', due: 24 * H, calendar: 'clock', esc: [[0, 'purchase_head']] },
  { task_type: 'po_delivery', due: 0, calendar: 'clock', reminders: [3 * D, 1 * D], repeat: 1 * D, esc: [[0, 'purchase_head'], [1 * D, 'planner']] },
  { task_type: 'unload_vehicle', due: 2 * H, calendar: 'clock', esc: [[0, 'stores_head']] },
  { task_type: 'incoming_inspection', due: 8 * H, reminders: [2 * H], esc: [[0, 'quality_head'], [4 * H, 'plant_head']] },
  { task_type: 'rejection_disposition', due: 24 * H, calendar: 'clock', esc: [[0, 'purchase_head']] },
  { task_type: 'issue_material', due: 2 * H, esc: [[0, 'stores_head'], [2 * H, 'plant_head']] },
  { task_type: 'start_job', due: 1 * H, esc: [[0, 'plant_head']] },
  { task_type: 'attend_breakdown', due: 15, calendar: 'clock', repeat: 15, esc: [[0, 'maintenance_head'], [30, 'plant_head']], critical: true, channels: ['whatsapp', 'app'] },
  { task_type: 'preventive_maintenance', due: 5 * D, calendar: 'clock', esc: [[0, 'maintenance_head'], [1 * D, 'plant_head']] },
  { task_type: 'send_challan', due: 4 * H, esc: [[0, 'purchase_head']] },
  { task_type: 'jobwork_return', due: 0, calendar: 'clock', repeat: 2 * D, esc: [[0, 'purchase_head']] },
  { task_type: 'jobwork_statutory', due: 0, calendar: 'clock', reminders: [30 * D, 15 * D, 7 * D], esc: [[0, 'owner']] },
  { task_type: 'final_inspection', due: 4 * H, esc: [[0, 'quality_head']] },
  { task_type: 'dispatch_goods', due: 24 * H, esc: [[0, 'plant_head']] },
  { task_type: 'fix_einvoice', due: 4 * H, esc: [[0, 'accounts_head'], [2 * H, 'owner']] },
  { task_type: 'invoice_without_irn', due: 4 * H, esc: [[0, 'accounts_head'], [2 * H, 'owner']] },
  { task_type: 'pod_followup', due: 3 * D, calendar: 'clock', esc: [[0, 'plant_head']] },
  { task_type: 'payment_followup', due: 0, calendar: 'clock', repeat: 7 * D, esc: [[15 * D, 'sales_head'], [15 * D, 'owner']] },
  { task_type: 'bill_mismatch', due: 24 * H, esc: [[0, 'purchase_head']] },
  { task_type: 'msme_payment', due: 0, calendar: 'clock', esc: [[0, 'owner']], channels: ['whatsapp', 'app'] },
  { task_type: 'compliance_due', due: 7 * D, calendar: 'clock', reminders: [3 * D, 1 * D], esc: [[0, 'owner']] },
  { task_type: 'complaint_containment', due: 24 * H, calendar: 'clock', reminders: [4 * H], esc: [[0, 'owner']] },
  { task_type: 'capa_action', due: 0, calendar: 'clock', reminders: [2 * D], repeat: 1 * D, esc: [[0, 'quality_head'], [2 * D, 'owner']] },
  { task_type: 'capa_effectiveness', due: 0, calendar: 'clock', esc: [[0, 'owner']] },
  { task_type: 'rfq_deadline', due: 0, calendar: 'clock', esc: [[0, 'purchase_head']] },
  { task_type: 'cycle_count', due: 8 * H, esc: [[0, 'stores_head']] },
];

type Act = Record<string, unknown>;
const task = (task_type: string, title: string, owner_role: string, closes_on: string[], extra: Act = {}): Act => ({ kind: 'task', task_type, title, owner_role, closes_on, ...extra });
const notify = (roles: string[], title: string, extra: Act = {}): Act => ({ kind: 'notify', roles, template: 'alert', title, ...extra });
const party = (to_path: string, title: string, channel = 'whatsapp'): Act => ({ kind: 'notify_party', to_path, channel, template: 'party_message', title });

/** Seeded workflow rules (SPEC §6.5). [key, name, trigger, conditions, actions] */
export const RULES: Array<[string, string, string, any[], Act[]]> = [
  ['enquiry-quote', 'New enquiry → quote in 24 working hours', 'enquiry.logged', [], [task('enquiry_quote', 'Quote {{payload.doc_no}} for {{payload.customer_name}}', 'sales', ['quotation.sent'], { notify_roles: ['sales_head'] })]],
  ['quote-followup', 'Quote sent → follow up day 3, 7, 14', 'quotation.sent', [], [task('quote_followup', 'Follow up quotation {{payload.doc_no}} ({{payload.customer_name}})', 'sales', ['customer_po.captured', 'quotation.lost'])]],
  ['po-mismatch', 'Customer PO differs from quote', 'customer_po.mismatch', [], [task('po_mismatch', 'Customer PO {{payload.po_no}} differs from the quotation', 'sales', ['sales_order.accepted'], { notify_roles: ['accountant'] })]],
  ['approvals', 'Approval requested → approver task', 'approval.requested', [], [task('approval', 'Approve {{event.entity_type}} {{payload.doc_no}} {{payload.reason}}', '', ['approval.decided'], { owner_role: undefined, owner_role_path: 'payload.approver_role', actions: ['approve', 'reject'], impact_amount_path: 'payload.value_paise' })]],
  ['margin-floor', 'Margin below floor → tell Sales Head', 'quotation.margin_below_floor', [], [notify(['sales_head'], 'Quotation {{payload.doc_no}} held: margin below floor')]],
  ['credit-block', 'Order blocked on credit → tell Sales and Owner', 'sales_order.credit_blocked', [], [notify(['sales', 'owner'], 'Order {{payload.doc_no}} ({{payload.customer_name}}) on credit hold: {{payload.reason}}')]],
  ['delivery-risk', 'Delivery date at risk', 'sales_order.delivery_at_risk', [], [task('delivery_at_risk', 'Delivery at risk: {{payload.doc_no}} {{payload.item_code}}', 'planner', ['invoice.saved'], { notify_roles: ['sales', 'plant_head'], priority: 'high' })]],
  ['po-ack', 'PO sent → acknowledgement and delivery follow-up', 'purchase_order.sent', [], [
    task('po_acknowledgement', 'Get acknowledgement for {{payload.doc_no}} from {{payload.vendor_name}}', 'purchase', ['purchase_order.acknowledged', 'purchase_order.received', 'purchase_order.partially_received']),
    task('po_delivery', 'Delivery due: {{payload.doc_no}} ({{payload.vendor_name}})', 'purchase', ['purchase_order.received'], { due_at_path: 'payload.due_date' }),
    party('payload.vendor_whatsapp', 'New PO {{payload.doc_no}} — please acknowledge with your committed date'),
  ]],
  ['rfq-sent', 'RFQ sent → follow up before the quote deadline', 'rfq.sent', [], [task('rfq_deadline', 'Collect quotes for {{payload.doc_no}} ({{payload.vendors}} vendors) by {{payload.deadline}}', 'purchase', ['rfq.awarded'], { due_at_path: 'payload.deadline', due_offset_minutes: -1440 })]],
  ['vehicle-gate', 'Vehicle at gate → unload in 2 h', 'gate_entry.vehicle_arrived', [], [task('unload_vehicle', 'Unload vehicle {{payload.vehicle_no}} ({{payload.doc_no}})', 'storekeeper', ['grn.saved'], { notify_roles: ['quality_inspector'] })]],
  ['incoming-inspection', 'GRN saved, inspection pending', 'grn_line.inspection_pending', [], [task('incoming_inspection', 'Inspect lot {{payload.lot_no}} {{payload.item_code}} ({{payload.qty}})', 'quality_inspector', ['inspection.saved'], { notify_roles: ['planner'], actions: ['accept', 'reject', 'hold', 'reassign'] })]],
  ['incoming-rejection', 'Material rejected → disposition in 24 h', 'inspection.rejected', [{ field: 'payload.stage', op: 'eq', value: 'incoming' }], [
    task('rejection_disposition', 'Decide disposition for {{payload.ncr_no}} ({{payload.item_code}} {{payload.qty}}, {{payload.vendor_name}})', 'purchase', ['ncr.dispositioned'], { notify_roles: ['accountant', 'planner'], impact_amount_path: 'payload.value_paise' }),
    party('payload.vendor_whatsapp', 'Material rejected at incoming inspection: {{payload.ncr_no}} {{payload.item_code}} qty {{payload.qty}} — {{payload.defect}}'),
  ]],
  ['issue-material', 'WO released → issue material in 2 h', 'work_order.released', [], [task('issue_material', 'Issue material for {{payload.doc_no}} ({{payload.item_code}})', 'storekeeper', ['work_order.material_issued'], { notify_roles: ['production_supervisor'] })]],
  ['start-job', 'Job ready → start within 1 h', 'job_card.ready', [], [task('start_job', 'Start {{payload.operation}} on {{payload.doc_no}} ({{payload.wo}})', 'production_supervisor', ['job_card.started'], { notify_roles: ['planner'] })]],
  ['rejection-limit', 'Rejection above limit on an operation', 'job_card.rejection_above_limit', [], [notify(['quality_head', 'production_supervisor', 'plant_head'], '{{payload.job_card}} {{payload.operation}}: rejection {{payload.reject_percent}}% above limit {{payload.limit_percent}}% ({{payload.ncr_no}})', { critical: true })]],
  ['breakdown', 'Machine breakdown → attend in 15 min (critical)', 'machine.breakdown_reported', [], [
    task('attend_breakdown', 'Breakdown {{payload.machine_code}}: {{payload.symptom}}', 'maintenance_technician', ['breakdown.attended', 'breakdown.closed'], { priority: 'critical', notify_roles: ['production_supervisor', 'planner'] }),
    notify(['sales'], '{{payload.machine_code}} down. Orders that may slip: {{payload.affected_orders}}', { critical: true }),
  ]],
  ['no-material', 'Downtime: no material', 'downtime.no_material', [], [notify(['storekeeper', 'stores_head'], 'No material at {{payload.machine_code}} {{payload.note}}', { critical: true })]],
  ['no-operator', 'Downtime: no operator', 'downtime.no_operator', [], [notify(['production_supervisor'], 'No operator at {{payload.machine_code}}', { critical: true })]],
  ['pm-due', 'Preventive maintenance due', 'pm.due', [], [task('preventive_maintenance', 'PM {{payload.name}} on {{payload.machine_code}} due {{payload.due}}', 'maintenance_technician', ['pm.completed'], { notify_roles: ['planner'] })]],
  ['tool-life', 'Tool near life limit', 'tool.near_life_limit', [], [notify(['tool_room', 'planner'], 'Tool {{payload.code}} at {{payload.used}} of {{payload.limit}}')]],
  ['send-challan', 'Challan drafted → send', 'jobwork_challan.drafted', [], [task('send_challan', 'Send challan {{payload.doc_no}} ({{payload.process}})', 'purchase', ['jobwork_challan.sent'])]],
  ['jobwork-return', 'Job-work material due back', 'jobwork_challan.sent', [], [
    task('jobwork_return', 'Get {{payload.doc_no}} back from {{payload.vendor_name}} ({{payload.qty}} nos)', 'purchase', ['jobwork_challan.received', 'jobwork_challan.closed'], { due_at_path: 'payload.expected_return', notify_roles: ['planner'] }),
    task('jobwork_statutory', 'Statutory return limit for {{payload.doc_no}} on {{payload.statutory_deadline}}', 'accountant', ['jobwork_challan.received', 'jobwork_challan.closed'], { due_at_path: 'payload.statutory_deadline', due_offset_minutes: -43200 }),
    party('payload.vendor_whatsapp', 'Challan {{payload.doc_no}} sent. Expected back by {{payload.expected_return}}. Reply with your return date.'),
  ]],
  ['final-inspection', 'Final inspection pending', 'work_order.final_inspection_pending', [], [task('final_inspection', 'Final inspection {{payload.doc_no}} {{payload.item_code}} ({{payload.qty}})', 'quality_inspector', ['inspection.saved'], { notify_roles: ['dispatch_clerk'] })]],
  ['dispatch-goods', 'Goods ready, not dispatched', 'work_order.fg_released', [{ field: 'payload.sales_order_id', op: 'exists' }], [task('dispatch_goods', 'Dispatch {{payload.qty}} from {{payload.doc_no}}', 'dispatch_clerk', ['invoice.saved'], { entity: { type: 'sales_order', id_path: 'payload.sales_order_id' }, notify_roles: ['sales'] })]],
  ['einvoice-rejected', 'Invoice IRN rejected', 'einvoice.rejected', [], [task('fix_einvoice', 'Fix e-invoice {{payload.doc_no}}: {{payload.reason}}', 'accountant', ['einvoice.irn_generated', 'invoice.cancelled'], { notify_roles: ['accounts_head'], priority: 'high' })]],
  ['einvoice-pending', 'Invoice without IRN', 'einvoice.pending', [], [task('invoice_without_irn', 'Invoice {{payload.doc_no}} has no IRN yet ({{payload.reason}})', 'accountant', ['einvoice.irn_generated', 'invoice.cancelled'], { notify_roles: ['accounts_head'] })]],
  ['invoice-customer', 'Invoice saved → customer notified', 'invoice.saved', [], [party('payload.customer_whatsapp', 'Invoice {{payload.doc_no}} for {{payload.so_no}} dispatched. Amount {{payload.total_paise}} paise, due {{payload.due_date}}.')]],
  ['payment-due', 'Customer payment due', 'payment.due', [], [task('payment_followup', 'Collect {{payload.doc_no}} from {{payload.customer_name}} ({{payload.days_overdue}} days overdue)', 'sales', ['invoice.paid'], { impact_amount_path: 'payload.impact_paise', notify_roles: ['accountant'] }), party('payload.customer_whatsapp', 'Reminder: invoice {{payload.doc_no}} is due.')]],
  ['bill-mismatch', 'Vendor bill mismatch (PO, GRN, bill)', 'vendor_bill.mismatch', [], [task('bill_mismatch', 'Resolve bill {{payload.doc_no}} from {{payload.vendor_name}}: {{payload.issues}}', 'purchase', ['vendor_bill.released'], { notify_roles: ['accountant'] })]],
  ['msme-limit', 'MSME vendor payment nearing limit', 'msme_payment.nearing_limit', [], [task('msme_payment', 'Pay {{payload.vendor_name}} (MSME) {{payload.doc_no}}: {{payload.days_left}} days to statutory limit', 'accountant', ['vendor_bill.paid'], { impact_amount_path: 'payload.open_paise', notify_roles: ['owner'] })]],
  ['cycle-count', 'Cycle count scheduled', 'cycle_count.scheduled', [], [task('cycle_count', 'Count {{payload.doc_no}} ({{payload.items}} items)', 'storekeeper', ['cycle_count.counted'], { notify_roles: ['accountant'] })]],
  ['shift-end', 'Shift ended → report', 'shift.ended', [], [notify(['plant_head', 'owner'], 'Shift {{payload.shift}}: good {{payload.good}}, rejected {{payload.rejected}}, downtime {{payload.downtime_minutes}} min')]],
  ['compliance-due', 'Licence / statutory date due', 'compliance.due', [], [task('compliance_due', '{{payload.name}} due in {{payload.days_left}} days', '', ['compliance.done'], { owner_role: undefined, owner_role_path: 'payload.owner_role', notify_roles: ['accounts_head'] })]],
  ['complaint', 'Customer complaint → containment in 24 h', 'customer_complaint.logged', [], [task('complaint_containment', 'Contain complaint {{payload.doc_no}} from {{payload.customer_name}}: {{payload.description}}', 'quality_head', ['customer_complaint.contained'], { notify_roles: ['sales', 'owner'], priority: 'high' })]],
  ['capa-action', 'CAPA opened → action by due date', 'capa.opened', [], [task('capa_action', 'CAPA {{payload.doc_no}}: {{payload.action}}', 'quality_head', ['capa.action_done'], { due_at_path: 'payload.due_date' })]],
  ['capa-effectiveness', 'CAPA action done → effectiveness check', 'capa.action_done', [], [task('capa_effectiveness', 'Check effectiveness of CAPA {{payload.doc_no}}', 'quality_head', ['capa.closed', 'capa.reopened'], { due_at_path: 'payload.effectiveness_due' })]],
  ['debit-note-vendor', 'Debit note → tell the vendor', 'debit_note.saved', [], [party('payload.vendor_whatsapp', 'Debit note {{payload.doc_no}} against {{payload.against}}: {{payload.reason}}')]],
  ['repeat-defect', 'Repeat defect suggests CAPA', 'quality.repeat_defect', [], [notify(['quality_head'], 'Repeat defect "{{payload.defect}}" ({{payload.count}} times): open a CAPA')]],
  ['drawing-released', 'New drawing revision released', 'drawing.revision_released', [], [notify(['production_supervisor', 'planner'], 'Drawing {{payload.drawing_no}} rev {{payload.revision}} released. Old revision blocked. Affected: {{payload.affected_work_orders}}')]],
];
