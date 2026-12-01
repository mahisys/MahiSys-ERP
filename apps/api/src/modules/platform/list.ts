import { ListQuery } from '../../common/zod';
import { fail } from '../../common/errors';

/**
 * List framework (SPEC §5 "Lists"): server-side pagination, sort, filter, search, CSV export.
 * `allowed` whitelists sortable/filterable columns.
 */
export function listArgs(q: ListQuery, allowed: string[], searchFields: string[] = []) {
  const where: Record<string, any> = {};
  if (q.filter) {
    let f: Record<string, unknown>;
    try { f = JSON.parse(q.filter); } catch { return fail('bad_filter', 'filter must be JSON'); }
    for (const [k, v] of Object.entries(f)) {
      if (!allowed.includes(k)) fail('bad_filter', `Cannot filter on ${k}`);
      where[k] = Array.isArray(v) ? { in: v } : v;
    }
  }
  if (q.q && searchFields.length) where.OR = searchFields.map((s) => ({ [s]: { contains: q.q, mode: 'insensitive' } }));
  let orderBy: any = { created_at: 'desc' };
  if (q.sort) {
    const desc = q.sort.startsWith('-');
    const field = desc ? q.sort.slice(1) : q.sort;
    if (!allowed.includes(field)) fail('bad_sort', `Cannot sort on ${field}`);
    orderBy = { [field]: desc ? 'desc' : 'asc' };
  }
  return { where, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize };
}

export function toCsv(rows: any[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]).filter((c) => typeof rows[0][c] !== 'object' || rows[0][c] === null || rows[0][c] instanceof Date);
  const cell = (v: any) => {
    const s = v instanceof Date ? v.toISOString() : v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

/** Adds display names next to party / item ids so list screens need no client-side joins. */
export async function withNames(prisma: any, rows: any[]): Promise<any[]> {
  if (!rows.length) return rows;
  const ids = (k: string) => [...new Set(rows.map((r) => r[k]).filter(Boolean))] as string[];
  const [vendors, customers, items, machines] = await Promise.all([
    'vendor_id' in rows[0] ? prisma.vendor.findMany({ where: { id: { in: ids('vendor_id') } }, select: { id: true, name: true } }) : [],
    'customer_id' in rows[0] ? prisma.customer.findMany({ where: { id: { in: ids('customer_id') } }, select: { id: true, name: true } }) : [],
    'item_id' in rows[0] ? prisma.item.findMany({ where: { id: { in: ids('item_id') } }, select: { id: true, code: true, name: true } }) : [],
    'machine_id' in rows[0] ? prisma.machine.findMany({ where: { id: { in: ids('machine_id') } }, select: { id: true, code: true } }) : [],
  ]);
  const by = (xs: any[]) => new Map(xs.map((x) => [x.id, x]));
  const V = by(vendors), C = by(customers), I = by(items), M = by(machines);
  return rows.map((r) => ({
    ...r,
    ...(r.vendor_id !== undefined ? { vendor_name: V.get(r.vendor_id)?.name ?? null } : {}),
    ...(r.customer_id !== undefined ? { customer_name: C.get(r.customer_id)?.name ?? null } : {}),
    ...(r.item_id !== undefined ? { item_code: I.get(r.item_id)?.code ?? null, item_name: I.get(r.item_id)?.name ?? null } : {}),
    ...(r.machine_id !== undefined ? { machine_code: M.get(r.machine_id)?.code ?? null } : {}),
  }));
}

export async function paged<T>(q: ListQuery, count: () => Promise<number>, rows: () => Promise<T[]>, res?: any) {
  const [total, data] = await Promise.all([count(), rows()]);
  if (q.format === 'csv' && res) {
    res.setHeader('content-type', 'text/csv');
    res.setHeader('content-disposition', 'attachment; filename="export.csv"');
    res.send(toCsv(data as any[]));
    return undefined;
  }
  return { data, total, page: q.page, pageSize: q.pageSize };
}
