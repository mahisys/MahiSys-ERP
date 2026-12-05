import { Injectable } from '@nestjs/common';
import { mulQtyRate, validateGstin, validateHsn } from '@mahisys/domain';
import { PrismaService } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { actorId } from '../../common/context';
import { d, dec } from '../../common/util';
import { StockService } from '../stores/stock.service';
import { PostingService } from '../accounts/posting.service';
import { AuditService } from '../platform/audit.service';

export type ImportKind = 'items' | 'customers' | 'vendors' | 'opening_stock';

/** Column templates (SPEC §14 data import). Required columns are marked with *. */
export const TEMPLATES: Record<ImportKind, string[]> = {
  items: ['code*', 'name*', 'type*', 'uom*', 'hsn', 'gst_percent', 'make_or_buy', 'lead_time_days', 'reorder_level', 'inspection_required', 'tracking'],
  customers: ['code*', 'name*', 'state_code*', 'gstin', 'billing_address', 'pincode', 'credit_limit_rupees', 'credit_days', 'whatsapp', 'email'],
  vendors: ['code*', 'name*', 'state_code*', 'gstin', 'msme_category', 'udyam_no', 'pan', 'tds_section', 'agreed_credit_days', 'whatsapp', 'email'],
  opening_stock: ['item_code*', 'warehouse_code*', 'lot_no*', 'heat_no', 'qty*', 'rate_rupees*', 'as_of*'],
};

/** Minimal RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const rupees = (s: string) => {
  if (!/^\d+(\.\d{1,2})?$/.test(s.trim())) throw new Error('must be an amount like 1250.50');
  const [r, p = ''] = s.trim().split('.');
  return BigInt(r) * 100n + BigInt((p + '00').slice(0, 2));
};

/**
 * Import framework: validate every row first and report all errors with row numbers;
 * write nothing unless the whole file is valid (all-or-nothing per file).
 */
@Injectable()
export class ImportService {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly posting: PostingService, private readonly audit: AuditService) {}

  async run(companyId: string, kind: ImportKind, csv: string, dryRun = false) {
    if (!TEMPLATES[kind]) fail('bad_kind', `Unknown import ${kind}`);
    const rows = parseCsv(csv);
    if (rows.length < 2) fail('empty', 'The file has no data rows');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const required = TEMPLATES[kind].filter((c) => c.endsWith('*')).map((c) => c.slice(0, -1));
    const missing = required.filter((c) => !header.includes(c));
    if (missing.length) fail('bad_header', `Missing columns: ${missing.join(', ')}`);
    const records = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
    const errors: Array<{ row: number; field: string; message: string }> = [];
    const err = (row: number, field: string, message: string) => errors.push({ row: row + 2, field, message });
    const seen = new Set<string>();
    records.forEach((r, i) => {
      for (const c of required) if (!r[c]) err(i, c, 'is required');
      const key = kind === 'opening_stock' ? `${r.item_code}|${r.warehouse_code}|${r.lot_no}` : r.code;
      if (key && seen.has(key)) err(i, 'code', 'appears twice in the file');
      seen.add(key);
      if (r.gstin && !validateGstin(r.gstin).valid) err(i, 'gstin', `invalid GSTIN (${validateGstin(r.gstin).reason})`);
      if (r.hsn && !validateHsn(r.hsn, 4).valid) err(i, 'hsn', 'HSN must be 4, 6 or 8 digits');
      if (r.state_code && !/^\d{2}$/.test(r.state_code)) err(i, 'state_code', 'must be 2 digits');
      if (kind === 'items' && r.type && !['raw', 'bought_out', 'semi_finished', 'finished', 'consumable', 'tool', 'service'].includes(r.type)) err(i, 'type', 'unknown item type');
      if (r.qty && !(Number(r.qty) > 0)) err(i, 'qty', 'must be a positive number');
      for (const f of ['rate_rupees', 'credit_limit_rupees']) if (r[f]) { try { rupees(r[f]); } catch (e: any) { err(i, f, e.message); } }
      if (r.as_of && !/^\d{4}-\d{2}-\d{2}$/.test(r.as_of)) err(i, 'as_of', 'use YYYY-MM-DD');
    });
    // Cross-checks against the database
    const items = await this.prisma.item.findMany({ where: { company_id: companyId } });
    const whs = await this.prisma.warehouse.findMany({ where: { company_id: companyId } });
    const existing = new Set((kind === 'items' ? items : kind === 'customers' ? await this.prisma.customer.findMany({ where: { company_id: companyId } }) : kind === 'vendors' ? await this.prisma.vendor.findMany({ where: { company_id: companyId } }) : []).map((x: any) => x.code));
    records.forEach((r, i) => {
      if (kind !== 'opening_stock' && existing.has(r.code)) err(i, 'code', 'already exists');
      if (kind === 'opening_stock') {
        if (r.item_code && !items.find((x) => x.code === r.item_code)) err(i, 'item_code', 'unknown item');
        if (r.warehouse_code && !whs.find((x) => x.code === r.warehouse_code)) err(i, 'warehouse_code', 'unknown warehouse');
      }
    });
    const job = await this.prisma.import_job.create({ data: { company_id: companyId, kind, status: errors.length ? 'failed' : dryRun ? 'validated' : 'running', total_rows: records.length, errors: errors as any, created_by: actorId() } });
    if (errors.length || dryRun) return { job_id: job.id, ok: errors.length === 0, total: records.length, errors };

    await this.prisma.tx(async (tx) => {
      for (const r of records) {
        if (kind === 'items') {
          await tx.item.create({ data: { company_id: companyId, code: r.code, name: r.name, type: r.type, uom: r.uom, hsn: r.hsn || null, gst_percent: dec(Number(r.gst_percent || 18)), make_or_buy: r.make_or_buy || (['finished', 'semi_finished'].includes(r.type) ? 'make' : 'buy'), lead_time_days: Number(r.lead_time_days || 0), reorder_level: dec(Number(r.reorder_level || 0)), inspection_required: /^(y|yes|true|1)$/i.test(r.inspection_required || ''), tracking: r.tracking || 'lot', created_by: actorId() } });
        } else if (kind === 'customers') {
          await tx.customer.create({ data: { company_id: companyId, code: r.code, name: r.name, state_code: r.state_code, gstin: r.gstin || null, billing_address: r.billing_address || null, pincode: r.pincode || null, credit_limit_paise: r.credit_limit_rupees ? rupees(r.credit_limit_rupees) : 0n, credit_days: Number(r.credit_days || 30), whatsapp: r.whatsapp || null, email: r.email || null } });
        } else if (kind === 'vendors') {
          await tx.vendor.create({ data: { company_id: companyId, code: r.code, name: r.name, state_code: r.state_code, gstin: r.gstin || null, msme_category: r.msme_category || null, udyam_no: r.udyam_no || null, pan: r.pan || null, tds_section: r.tds_section || null, agreed_credit_days: Number(r.agreed_credit_days || 30), whatsapp: r.whatsapp || null, email: r.email || null } });
        } else {
          const item = items.find((x) => x.code === r.item_code)!;
          const wh = whs.find((x) => x.code === r.warehouse_code)!;
          const qty = Number(r.qty);
          const value = mulQtyRate(qty, rupees(r.rate_rupees));
          const lot = await tx.lot.upsert({ where: { company_id_item_id_lot_no: { company_id: companyId, item_id: item.id, lot_no: r.lot_no } }, create: { company_id: companyId, item_id: item.id, lot_no: r.lot_no, heat_no: r.heat_no || null, qc_status: 'accepted', source_type: 'opening_stock', source_id: job.id }, update: {} });
          await this.stock.receive(tx, { companyId, docDate: d(r.as_of), refType: 'opening_stock', refId: job.id, itemId: item.id, warehouseId: wh.id, lotId: lot.id, heatNo: r.heat_no || null, qty, valuePaise: value, idempotencyKey: `open:${job.id}:${lot.id}:${wh.id}` });
          if (wh.is_valued && value > 0n) {
            const key = item.type === 'bought_out' ? 'inventory_bought_out' : item.type === 'finished' || item.type === 'semi_finished' ? 'inventory_fg' : 'inventory_raw';
            await this.posting.postKeyed(tx, { companyId, docDate: d(r.as_of), sourceType: 'opening_stock', sourceId: `${job.id}:${lot.id}`, eventName: 'opening_stock', narration: `Opening stock ${item.code} ${r.lot_no}`, lines: [{ key, debitPaise: value }, { key: 'opening_balance', creditPaise: value }] });
          }
        }
      }
      await tx.import_job.update({ where: { id: job.id }, data: { status: 'done', ok_rows: records.length } });
      await this.audit.record(tx, 'import_job', job.id, 'import', undefined, { kind, rows: records.length });
    }, );
    return { job_id: job.id, ok: true, total: records.length, errors: [] };
  }
}
