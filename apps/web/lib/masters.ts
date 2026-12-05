/**
 * Master data screens: one config per entity the API's /masters/:entity supports
 * (apps/api/src/modules/masters/masters.controller.ts), plus pure helpers that turn
 * a row into form values and form values into the POST/PUT body.
 */
import { GST_STATE_NAMES, rupeesToPaise, validateGstin, validateHsn } from '@mahisys/domain';

export type MasterEntity = 'item' | 'customer' | 'vendor' | 'work_centre' | 'machine' | 'warehouse' | 'tool' | 'transporter' | 'instrument';

export type FieldKind = 'text' | 'textarea' | 'email' | 'number' | 'int' | 'money' | 'select' | 'bool' | 'date' | 'state' | 'gstin' | 'hsn' | 'lookup' | 'party' | 'plant' | 'unit';

export interface Option { value: string; label: string }

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  options?: Option[];
  /** For `lookup`: the master entity whose rows fill the dropdown. */
  lookup?: MasterEntity;
  /** Lookup dropdowns that may be emptied again (the API takes null). */
  nullable?: boolean;
  placeholder?: string;
  help?: string;
  /** Default on a new record. */
  initial?: string;
  /** Hidden from users without `<entity>:view_cost` (the API masks these). */
  sensitive?: boolean;
}

export interface ColumnDef { key: string; header: string; sort?: boolean }

export interface EntityDef {
  key: MasterEntity;
  label: string;
  plural: string;
  fields: FieldDef[];
  columns: ColumnDef[];
}

const opts = (pairs: Array<[string, string]>): Option[] => pairs.map(([value, label]) => ({ value, label }));

export const ITEM_TYPES = opts([['raw', 'Raw material'], ['bought_out', 'Bought-out part'], ['semi_finished', 'Semi-finished'], ['finished', 'Finished good'], ['consumable', 'Consumable'], ['tool', 'Tool'], ['service', 'Service']]);
export const UNITS = ['NOS', 'KGS', 'MTR', 'LTR', 'SET', 'PCS', 'PAIR', 'BOX', 'SQM', 'TON'];
export const GST_RATES = opts([['0', '0%'], ['5', '5%'], ['12', '12%'], ['18', '18%'], ['28', '28%']]);
export const STATE_OPTIONS: Option[] = Object.entries(GST_STATE_NAMES).map(([code, name]) => ({ value: code, label: `${code} · ${name}` }));

export const ENTITIES: EntityDef[] = [
  {
    key: 'item', label: 'Item', plural: 'Items',
    fields: [
      { key: 'code', label: 'Item code', kind: 'text', required: true, placeholder: 'FA-100' },
      { key: 'name', label: 'Name', kind: 'text', required: true, placeholder: 'Flange 100 mm' },
      { key: 'type', label: 'Type', kind: 'select', required: true, options: ITEM_TYPES, initial: 'finished' },
      { key: 'uom', label: 'Unit', kind: 'unit', required: true, initial: 'NOS' },
      { key: 'make_or_buy', label: 'Made or bought', kind: 'select', options: opts([['make', 'Made in-house'], ['buy', 'Bought'], ['jobwork', 'Job work (sent outside)']]), initial: 'make' },
      { key: 'hsn', label: 'HSN code', kind: 'hsn', placeholder: '7307' },
      { key: 'gst_percent', label: 'GST rate', kind: 'select', options: GST_RATES, initial: '18' },
      { key: 'production_mode', label: 'Production', kind: 'select', options: opts([['make_to_order', 'Make to order'], ['make_to_stock', 'Make to stock']]) },
      { key: 'tracking', label: 'Tracking', kind: 'select', options: opts([['lot', 'By lot'], ['heat', 'By heat number'], ['serial', 'By serial number'], ['none', 'No tracking']]), initial: 'lot' },
      { key: 'valuation_method', label: 'Stock valuation', kind: 'select', options: opts([['weighted_average', 'Weighted average'], ['fifo', 'First in, first out']]) },
      { key: 'lead_time_days', label: 'Lead time (days)', kind: 'int' },
      { key: 'reorder_level', label: 'Reorder level', kind: 'number' },
      { key: 'min_qty', label: 'Minimum stock', kind: 'number' },
      { key: 'max_qty', label: 'Maximum stock', kind: 'number' },
      { key: 'safety_stock', label: 'Safety stock', kind: 'number' },
      { key: 'shelf_life_days', label: 'Shelf life (days)', kind: 'int' },
      { key: 'rejection_limit_percent', label: 'Rejection limit %', kind: 'number' },
      { key: 'standard_cost_paise', label: 'Standard cost ₹', kind: 'money', sensitive: true },
      { key: 'inspection_required', label: 'Inspect on receipt (lots go on QC hold)', kind: 'bool' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'type', header: 'Type', sort: true }, { key: 'uom', header: 'Unit' }, { key: 'make_or_buy', header: 'Source', sort: true }, { key: 'hsn', header: 'HSN' }, { key: 'gst_percent', header: 'GST %' }],
  },
  {
    key: 'customer', label: 'Customer', plural: 'Customers',
    fields: [
      { key: 'code', label: 'Customer code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'gstin', label: 'GSTIN', kind: 'gstin', placeholder: '27AAAAA0000A1Z5', help: 'State is filled in from the GSTIN.' },
      { key: 'state_code', label: 'State', kind: 'state', required: true, initial: '27' },
      { key: 'billing_address', label: 'Billing address', kind: 'textarea' },
      { key: 'shipping_address', label: 'Shipping address', kind: 'textarea' },
      { key: 'pincode', label: 'PIN code', kind: 'text' },
      { key: 'credit_days', label: 'Payment terms (days)', kind: 'int', initial: '30' },
      { key: 'credit_limit_paise', label: 'Credit limit ₹', kind: 'money', sensitive: true },
      { key: 'margin_floor_percent', label: 'Lowest allowed margin %', kind: 'number', sensitive: true },
      { key: 'whatsapp', label: 'WhatsApp number', kind: 'text' },
      { key: 'email', label: 'Email', kind: 'email' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'gstin', header: 'GSTIN' }, { key: 'state_code', header: 'State', sort: true }, { key: 'credit_days', header: 'Terms (days)' }, { key: 'credit_limit_paise', header: 'Credit limit' }],
  },
  {
    key: 'vendor', label: 'Vendor', plural: 'Vendors',
    fields: [
      { key: 'code', label: 'Vendor code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'gstin', label: 'GSTIN', kind: 'gstin', placeholder: '27AAAAA0000A1Z5', help: 'State and PAN are filled in from the GSTIN.' },
      { key: 'state_code', label: 'State', kind: 'state', required: true, initial: '27' },
      { key: 'pan', label: 'PAN', kind: 'text' },
      { key: 'address', label: 'Address', kind: 'textarea' },
      { key: 'msme_category', label: 'MSME category', kind: 'select', nullable: true, options: opts([['micro', 'Micro'], ['small', 'Small'], ['medium', 'Medium']]), help: 'MSME vendors must be paid within 45 days.' },
      { key: 'udyam_no', label: 'Udyam registration no.', kind: 'text' },
      { key: 'agreed_credit_days', label: 'Payment terms (days)', kind: 'int', initial: '30' },
      { key: 'has_written_payment_agreement', label: 'Written payment agreement on file', kind: 'bool' },
      { key: 'tds_section', label: 'TDS section', kind: 'select', options: opts([['194C', '194C · Contractors / job work'], ['194Q', '194Q · Purchase of goods'], ['194J', '194J · Professional / technical'], ['194I', '194I · Rent'], ['194H', '194H · Commission']]) },
      { key: 'whatsapp', label: 'WhatsApp number', kind: 'text' },
      { key: 'email', label: 'Email', kind: 'email' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'gstin', header: 'GSTIN' }, { key: 'state_code', header: 'State' }, { key: 'msme_category', header: 'MSME', sort: true }, { key: 'agreed_credit_days', header: 'Terms (days)' }],
  },
  {
    key: 'work_centre', label: 'Work centre', plural: 'Work centres',
    fields: [
      { key: 'code', label: 'Code', kind: 'text', required: true, placeholder: 'CNC' },
      { key: 'name', label: 'Name', kind: 'text', required: true, placeholder: 'CNC turning' },
      { key: 'plant_id', label: 'Plant', kind: 'plant', required: true },
      { key: 'hourly_rate_paise', label: 'Machine rate ₹ per hour', kind: 'money', sensitive: true },
      { key: 'labour_rate_paise', label: 'Labour rate ₹ per hour', kind: 'money', sensitive: true },
      { key: 'available_minutes_per_day', label: 'Minutes available per day', kind: 'int', initial: '480' },
      { key: 'is_outside', label: 'Outside work centre (job work vendor)', kind: 'bool' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'hourly_rate_paise', header: 'Rate / hour' }, { key: 'available_minutes_per_day', header: 'Minutes / day' }, { key: 'is_outside', header: 'Outside' }],
  },
  {
    key: 'machine', label: 'Machine', plural: 'Machines',
    fields: [
      { key: 'code', label: 'Machine code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'plant_id', label: 'Plant', kind: 'plant', required: true },
      { key: 'work_centre_id', label: 'Work centre', kind: 'lookup', lookup: 'work_centre', required: true },
      { key: 'parent_id', label: 'Part of machine (optional)', kind: 'lookup', lookup: 'machine', nullable: true },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'work_centre_id', header: 'Work centre' }, { key: 'status', header: 'Status', sort: true }],
  },
  {
    key: 'warehouse', label: 'Warehouse', plural: 'Warehouses',
    fields: [
      { key: 'code', label: 'Code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'plant_id', label: 'Plant', kind: 'plant', required: true },
      { key: 'kind', label: 'Kind', kind: 'select', required: true, initial: 'stores', options: opts([['stores', 'Stores'], ['wip', 'Work in progress'], ['fg', 'Finished goods'], ['qc_hold', 'QC hold'], ['rejected', 'Rejected'], ['at_vendor', 'At vendor (job work)'], ['customer_owned', 'Customer-owned material']]) },
      { key: 'party_id', label: 'Vendor / customer (for at-vendor or customer-owned)', kind: 'party', nullable: true },
      { key: 'is_valued', label: 'Stock here counts in inventory value', kind: 'bool', initial: 'true' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'kind', header: 'Kind', sort: true }, { key: 'is_valued', header: 'Valued' }],
  },
  {
    key: 'tool', label: 'Tool / die', plural: 'Tools & dies',
    fields: [
      { key: 'code', label: 'Tool code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'kind', label: 'Kind', kind: 'select', required: true, initial: 'die', options: opts([['tool', 'Tool'], ['die', 'Die'], ['mould', 'Mould'], ['fixture', 'Fixture'], ['gauge', 'Gauge']]) },
      { key: 'life_limit', label: 'Life limit', kind: 'int', required: true },
      { key: 'life_unit', label: 'Life counted in', kind: 'select', required: true, initial: 'strokes', options: opts([['strokes', 'Strokes'], ['shots', 'Shots'], ['pieces', 'Pieces']]) },
      { key: 'warn_percent', label: 'Warn at % of life used', kind: 'int', initial: '80' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'kind', header: 'Kind' }, { key: 'life_limit', header: 'Life limit' }, { key: 'used_life', header: 'Used', sort: true }],
  },
  {
    key: 'transporter', label: 'Transporter', plural: 'Transporters',
    fields: [
      { key: 'code', label: 'Code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'gstin', label: 'GSTIN / transporter ID', kind: 'gstin' },
      { key: 'whatsapp', label: 'WhatsApp number', kind: 'text' },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name', sort: true }, { key: 'gstin', header: 'GSTIN' }, { key: 'whatsapp', header: 'WhatsApp' }],
  },
  {
    key: 'instrument', label: 'Instrument', plural: 'Gauges & instruments',
    fields: [
      { key: 'code', label: 'Instrument code', kind: 'text', required: true },
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'calibration_due', label: 'Calibration due', kind: 'date', required: true },
    ],
    columns: [{ key: 'code', header: 'Code', sort: true }, { key: 'name', header: 'Name' }, { key: 'calibration_due', header: 'Calibration due', sort: true }],
  },
];

export const entityDef = (k: string): EntityDef | undefined => ENTITIES.find((e) => e.key === k);

export type FormValues = Record<string, string>;

/** Paise (string/bigint) → rupees text for an input, e.g. "125050" → "1250.50". */
export function paiseToRupeesText(p: unknown): string {
  if (p === null || p === undefined || p === '') return '';
  let n: bigint;
  try {
    n = BigInt(String(p));
  } catch {
    return '';
  }
  const neg = n < 0n;
  const a = neg ? -n : n;
  const r = a / 100n;
  const f = a % 100n;
  return `${neg ? '-' : ''}${r}${f ? `.${String(f).padStart(2, '0').replace(/0$/, '')}` : ''}`;
}

/** Form values for a new record (field defaults) or for editing `row`. */
export function toFormValues(def: EntityDef, row?: Record<string, unknown> | null, plantId?: string | null): FormValues {
  const v: FormValues = {};
  for (const f of def.fields) {
    if (!row) {
      v[f.key] = f.kind === 'plant' ? plantId ?? '' : f.initial ?? (f.kind === 'bool' ? 'false' : '');
      continue;
    }
    const x = row[f.key];
    if (f.kind === 'money') v[f.key] = paiseToRupeesText(x);
    else if (f.kind === 'bool') v[f.key] = x ? 'true' : 'false';
    else if (f.kind === 'date') v[f.key] = x ? String(x).slice(0, 10) : '';
    else if (f.kind === 'number' || f.kind === 'int' || f.key === 'gst_percent') v[f.key] = x === null || x === undefined ? '' : String(Number(x));
    else v[f.key] = x === null || x === undefined ? '' : String(x);
  }
  return v;
}

const NUM = /^-?\d+(\.\d+)?$/;

/** Plain-language problems with the form, keyed by field (empty when it can be saved). */
export function validateForm(def: EntityDef, v: FormValues, hidden: string[] = []): Record<string, string> {
  const e: Record<string, string> = {};
  for (const f of def.fields) {
    if (hidden.includes(f.key)) continue;
    const s = (v[f.key] ?? '').trim();
    if (f.required && !s) {
      e[f.key] = `${f.label} is needed`;
      continue;
    }
    if (!s) continue;
    if ((f.kind === 'number' || f.kind === 'money') && !NUM.test(s)) e[f.key] = 'Enter a number, like 12.5';
    else if (f.kind === 'int' && !/^\d+$/.test(s)) e[f.key] = 'Enter a whole number';
    else if (f.kind === 'money' && !/^\d+(\.\d{1,2})?$/.test(s)) e[f.key] = 'Enter rupees with up to 2 decimals';
    else if (f.kind === 'gstin') {
      const r = validateGstin(s);
      if (!r.valid) e[f.key] = `GSTIN is not valid: ${r.reason}`;
    } else if (f.kind === 'hsn' && !validateHsn(s, 4).valid) e[f.key] = 'HSN must be 4, 6 or 8 digits';
    else if (f.kind === 'state' && !/^\d{2}$/.test(s)) e[f.key] = 'Choose the state';
    else if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) e[f.key] = 'Enter a valid email address';
  }
  if (def.key === 'tool' && v.life_limit && Number(v.life_limit) <= 0) e.life_limit = 'Life limit must be more than 0';
  return e;
}

/**
 * The API body. On create every filled field is sent; on edit (`initial` given) only the
 * fields that changed, so hidden cost fields are never overwritten. Emptied optional
 * text fields are sent as "" (lookups and MSME as null); emptied numbers are left alone.
 */
export function toBody(def: EntityDef, v: FormValues, initial?: FormValues, hidden: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (hidden.includes(f.key)) continue;
    const raw = v[f.key] ?? '';
    if (initial && raw === (initial[f.key] ?? '')) continue;
    const s = raw.trim();
    if (f.kind === 'bool') {
      out[f.key] = raw === 'true';
      continue;
    }
    if (!s) {
      if (!initial) continue;
      if (f.nullable) out[f.key] = null;
      else if (['text', 'textarea', 'gstin', 'hsn'].includes(f.kind)) out[f.key] = '';
      continue;
    }
    if (f.kind === 'money') out[f.key] = rupeesToPaise(s).toString();
    else if (f.kind === 'number' || f.kind === 'int') out[f.key] = Number(s);
    else if (f.key === 'gst_percent') out[f.key] = Number(s);
    else if (f.kind === 'gstin') out[f.key] = s.toUpperCase();
    else out[f.key] = s;
  }
  return out;
}

/** Fields a GSTIN fills in: state code (first 2 characters) and PAN (characters 3–12). */
export function fromGstin(gstin: string): { state_code?: string; pan?: string } {
  const s = gstin.trim().toUpperCase();
  if (!validateGstin(s).valid) return {};
  return { state_code: s.slice(0, 2), pan: s.slice(2, 12) };
}

// ───────────── Imports ─────────────

export const IMPORT_KINDS: Array<{ key: string; label: string; help: string; example: string }> = [
  { key: 'items', label: 'Items', help: 'One row per item. Type is one of raw, bought_out, semi_finished, finished, consumable, tool, service.', example: 'FA-200,Flange 200 mm,finished,NOS,7307,18,make,7,0,yes,lot' },
  { key: 'customers', label: 'Customers', help: 'State code is the 2-digit GST state code (27 for Maharashtra). Credit limit in rupees.', example: 'C-ACME,Acme Pumps Pvt Ltd,27,27AAPFU0939F1ZV,Plot 12 MIDC Pune,411019,500000,30,9822000000,accounts@acme.example' },
  { key: 'vendors', label: 'Vendors', help: 'MSME category is micro, small or medium (leave empty if not MSME).', example: 'V-STEEL,Shree Steels,27,27AAPFU0939F1ZV,small,UDYAM-MH-26-0012345,AAPFU0939F,194Q,45,9822000001,sales@steel.example' },
  { key: 'opening_stock', label: 'Opening stock', help: 'Use the item code and warehouse code from the masters. Rate is rupees per unit; as_of is the date in YYYY-MM-DD.', example: 'EN8-110,STORES,OPEN-001,H1234,250,78.50,2026-04-01' },
];

export interface ImportTemplate { columns: string[]; csv: string }
export interface ImportResult { job_id: string; ok: boolean; total: number; errors: Array<{ row: number; field: string; message: string }> }

/** Rows in a CSV text, not counting the header (blank lines ignored). */
export function csvDataRows(text: string): number {
  return Math.max(0, text.split(/\r?\n/).filter((l) => l.replace(/,/g, '').trim() !== '').length - 1);
}

// ───────────── BOM and routing forms ─────────────

export interface BomLineDraft { child_item_id: string; qty: string; uom: string; scrap_percent: string; line_kind: string }
export interface RoutingOpDraft { seq: string; name: string; work_centre_id: string; setup_minutes: string; cycle_minutes: string; is_outside: boolean; jobwork_vendor_id: string; rate: string; is_inspection_point: boolean }

export const LINE_KINDS = opts([['made', 'Made'], ['bought', 'Bought'], ['jobwork', 'Job work'], ['phantom', 'Phantom (kit)'], ['by_product', 'By-product']]);

/** Default BOM line type from the child item's make/buy setting. */
export function lineKindFor(makeOrBuy: unknown): string {
  return makeOrBuy === 'make' ? 'made' : makeOrBuy === 'jobwork' ? 'jobwork' : 'bought';
}

export function bomProblems(itemId: string, lines: BomLineDraft[]): string[] {
  const p: string[] = [];
  if (!lines.length) p.push('Add at least one line.');
  lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.child_item_id) p.push(`Line ${n}: choose the item.`);
    else if (l.child_item_id === itemId) p.push(`Line ${n}: an item cannot contain itself.`);
    if (!(Number(l.qty) > 0)) p.push(`Line ${n}: quantity must be more than 0.`);
    if (l.scrap_percent && !(Number(l.scrap_percent) >= 0)) p.push(`Line ${n}: scrap % cannot be negative.`);
    if (!l.uom.trim()) p.push(`Line ${n}: unit is needed.`);
  });
  const ids = lines.map((l) => l.child_item_id).filter(Boolean);
  if (new Set(ids).size !== ids.length) p.push('The same item is on two lines. Put it on one line.');
  return p;
}

export function bomBody(itemId: string, lines: BomLineDraft[]) {
  return { item_id: itemId, lines: lines.map((l) => ({ child_item_id: l.child_item_id, qty: Number(l.qty), uom: l.uom.trim(), scrap_percent: Number(l.scrap_percent || 0), line_kind: l.line_kind })) };
}

export function routingProblems(ops: RoutingOpDraft[]): string[] {
  const p: string[] = [];
  if (!ops.length) p.push('Add at least one operation.');
  ops.forEach((o, i) => {
    const n = i + 1;
    if (!/^\d+$/.test(o.seq)) p.push(`Operation ${n}: step number must be a whole number.`);
    if (!o.name.trim()) p.push(`Operation ${n}: name is needed.`);
    if (!o.work_centre_id) p.push(`Operation ${n}: choose the work centre.`);
    if (o.setup_minutes && !(Number(o.setup_minutes) >= 0)) p.push(`Operation ${n}: setup minutes must be a number.`);
    if (o.cycle_minutes && !(Number(o.cycle_minutes) >= 0)) p.push(`Operation ${n}: cycle minutes must be a number.`);
    if (o.is_outside && !o.jobwork_vendor_id) p.push(`Operation ${n}: choose the job-work vendor.`);
    if (o.is_outside && o.rate && !/^\d+(\.\d{1,2})?$/.test(o.rate.trim())) p.push(`Operation ${n}: job-work rate must be rupees, like 12.50.`);
  });
  const seqs = ops.map((o) => o.seq);
  if (new Set(seqs).size !== seqs.length) p.push('Two operations have the same step number.');
  return p;
}

export function routingBody(itemId: string, ops: RoutingOpDraft[]) {
  return {
    item_id: itemId,
    operations: [...ops]
      .sort((a, b) => Number(a.seq) - Number(b.seq))
      .map((o) => ({
        seq: Number(o.seq),
        name: o.name.trim(),
        work_centre_id: o.work_centre_id,
        setup_minutes: Number(o.setup_minutes || 0),
        cycle_minutes: Number(o.cycle_minutes || 0),
        is_outside: o.is_outside,
        is_inspection_point: o.is_inspection_point,
        ...(o.is_outside ? { jobwork_vendor_id: o.jobwork_vendor_id, jobwork_rate_paise: rupeesToPaise(o.rate.trim() || '0').toString() } : {}),
      })),
  };
}
