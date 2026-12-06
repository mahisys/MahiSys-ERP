import { Injectable } from '@nestjs/common';
import { Prisma } from '@mahisys/db';
import { PrismaService } from '../../common/prisma.service';
import { fail } from '../../common/errors';

type ColType = 'text' | 'number' | 'money' | 'date';
interface Dataset { label: string; from: string; columns: Record<string, { sql: string; type: ColType; label: string }> }

/**
 * Datasets for the report builder (SPEC §5). Each is a fixed FROM clause with whitelisted
 * column expressions; user input only ever chooses among these names, so no user SQL runs.
 * Every dataset is filtered by the caller's company.
 */
export const DATASETS: Record<string, Dataset> = {
  sales_orders: {
    label: 'Sales order lines',
    from: `sales_order_line l JOIN sales_order o ON o.id = l.sales_order_id JOIN customer c ON c.id = o.customer_id JOIN item i ON i.id = l.item_id`,
    columns: {
      doc_no: { sql: 'o.doc_no', type: 'text', label: 'Order' }, doc_date: { sql: 'o.doc_date', type: 'date', label: 'Date' }, status: { sql: 'o.status', type: 'text', label: 'Status' },
      customer: { sql: 'c.name', type: 'text', label: 'Customer' }, item: { sql: 'i.code', type: 'text', label: 'Item' }, qty: { sql: 'l.qty', type: 'number', label: 'Qty' },
      dispatched_qty: { sql: 'l.dispatched_qty', type: 'number', label: 'Dispatched' }, value_paise: { sql: 'ROUND(l.qty * l.rate_paise)', type: 'money', label: 'Value' },
      delivery_date: { sql: 'l.delivery_date', type: 'date', label: 'Delivery' },
    },
  },
  invoices: {
    label: 'Invoices',
    from: `invoice v JOIN customer c ON c.id = v.customer_id`,
    columns: {
      doc_no: { sql: 'v.doc_no', type: 'text', label: 'Invoice' }, doc_date: { sql: 'v.doc_date', type: 'date', label: 'Date' }, doc_type: { sql: 'v.doc_type', type: 'text', label: 'Type' },
      customer: { sql: 'c.name', type: 'text', label: 'Customer' }, status: { sql: 'v.status', type: 'text', label: 'Status' }, einvoice_status: { sql: 'v.einvoice_status', type: 'text', label: 'E-invoice' },
      taxable_paise: { sql: 'v.taxable_paise', type: 'money', label: 'Taxable' }, total_paise: { sql: 'v.total_paise', type: 'money', label: 'Total' },
      open_paise: { sql: 'v.total_paise - v.received_paise', type: 'money', label: 'Open' }, due_date: { sql: 'v.due_date', type: 'date', label: 'Due' },
    },
  },
  production: {
    label: 'Production entries',
    from: `production_entry e JOIN job_card j ON j.id = e.job_card_id JOIN work_order w ON w.id = j.work_order_id JOIN item i ON i.id = w.item_id LEFT JOIN machine m ON m.id = e.machine_id`,
    columns: {
      date: { sql: "(e.start_at AT TIME ZONE 'Asia/Kolkata')::date", type: 'date', label: 'Date' }, work_order: { sql: 'w.doc_no', type: 'text', label: 'WO' }, item: { sql: 'i.code', type: 'text', label: 'Item' },
      operation: { sql: 'j.operation_name', type: 'text', label: 'Operation' }, machine: { sql: 'm.code', type: 'text', label: 'Machine' },
      good_qty: { sql: 'e.good_qty', type: 'number', label: 'Good' }, reject_qty: { sql: 'e.reject_qty', type: 'number', label: 'Rejected' },
      minutes: { sql: 'ROUND(EXTRACT(EPOCH FROM (e.end_at - e.start_at)) / 60)', type: 'number', label: 'Minutes' },
    },
  },
  stock: {
    label: 'Stock by item and warehouse',
    from: `stock_ledger_entry s JOIN item i ON i.id = s.item_id JOIN warehouse w ON w.id = s.warehouse_id`,
    columns: {
      item: { sql: 'i.code', type: 'text', label: 'Item' }, item_type: { sql: 'i.type', type: 'text', label: 'Type' }, warehouse: { sql: 'w.code', type: 'text', label: 'Warehouse' },
      qty: { sql: 's.qty_in - s.qty_out', type: 'number', label: 'Qty' }, value_paise: { sql: 's.value_in_paise - s.value_out_paise', type: 'money', label: 'Value' }, doc_date: { sql: 's.doc_date', type: 'date', label: 'Date' },
    },
  },
  vendor_bills: {
    label: 'Vendor bills',
    from: `vendor_bill b JOIN vendor v ON v.id = b.vendor_id`,
    columns: {
      doc_no: { sql: 'b.doc_no', type: 'text', label: 'Bill' }, doc_date: { sql: 'b.doc_date', type: 'date', label: 'Date' }, vendor: { sql: 'v.name', type: 'text', label: 'Vendor' },
      msme: { sql: "COALESCE(v.msme_category, '')", type: 'text', label: 'MSME' }, kind: { sql: 'b.kind', type: 'text', label: 'Kind' }, status: { sql: 'b.status', type: 'text', label: 'Status' },
      total_paise: { sql: 'b.total_paise', type: 'money', label: 'Total' }, open_paise: { sql: 'b.total_paise - b.tds_paise - b.paid_paise', type: 'money', label: 'Open' }, due_date: { sql: 'b.due_date', type: 'date', label: 'Due' },
    },
  },
  tasks: {
    label: 'Tasks',
    from: `task t LEFT JOIN "user" u ON u.id = t.owner_user_id`,
    columns: {
      type: { sql: 't.type', type: 'text', label: 'Type' }, title: { sql: 't.title', type: 'text', label: 'Title' }, owner_role: { sql: 't.owner_role', type: 'text', label: 'Role' },
      owner: { sql: 'u.name', type: 'text', label: 'Owner' }, status: { sql: 't.status', type: 'text', label: 'Status' }, due: { sql: "(t.due_at AT TIME ZONE 'Asia/Kolkata')::date", type: 'date', label: 'Due' },
      escalation_level: { sql: 't.escalation_level', type: 'number', label: 'Escalation' }, overdue: { sql: "CASE WHEN t.status IN ('open','acknowledged') AND t.due_at < now() THEN 1 ELSE 0 END", type: 'number', label: 'Overdue' },
    },
  },
};

const COMPANY_COL: Record<string, string> = { sales_orders: 'o.company_id', invoices: 'v.company_id', production: 'e.company_id', stock: 's.company_id', vendor_bills: 'b.company_id', tasks: 't.company_id' };

export interface ReportSpec {
  dataset: string;
  columns: string[];
  filters?: Array<{ column: string; op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in'; value?: unknown }>;
  group_by?: string[];
  sort?: { column: string; desc?: boolean };
  limit?: number;
}

@Injectable()
export class ReportService {
  constructor(private readonly prisma: PrismaService) {}

  /** Builds a parameterised query from whitelisted parts. Grouped reports sum number/money columns. */
  async run(companyId: string, spec: ReportSpec) {
    const ds = DATASETS[spec.dataset];
    if (!ds) fail('bad_dataset', `Unknown dataset ${spec.dataset}`);
    const col = (c: string) => {
      const x = ds.columns[c];
      if (!x) fail('bad_column', `Unknown column ${c} in ${spec.dataset}`);
      return x;
    };
    if (!spec.columns.length) fail('bad_columns', 'Pick at least one column');
    const groups = spec.group_by ?? [];
    groups.forEach(col);
    const selects = spec.columns.map((c) => {
      const x = col(c);
      const agg = groups.length && !groups.includes(c) ? ((x.type === 'number' || x.type === 'money') ? `SUM(${x.sql})` : `MAX(${x.sql})`) : x.sql;
      return Prisma.sql`${Prisma.raw(agg)} AS ${Prisma.raw(`"${c}"`)}`;
    });
    const where: Prisma.Sql[] = [Prisma.sql`${Prisma.raw(COMPANY_COL[spec.dataset])} = ${companyId}::uuid`];
    for (const f of spec.filters ?? []) {
      const x = col(f.column);
      const lhs = Prisma.raw(x.sql);
      const v = x.type === 'date' ? Prisma.sql`${String(f.value)}::date` : x.type === 'text' ? Prisma.sql`${String(f.value)}` : Prisma.sql`${Number(f.value)}`;
      switch (f.op) {
        case 'eq': where.push(Prisma.sql`${lhs} = ${v}`); break;
        case 'ne': where.push(Prisma.sql`${lhs} <> ${v}`); break;
        case 'gt': where.push(Prisma.sql`${lhs} > ${v}`); break;
        case 'gte': where.push(Prisma.sql`${lhs} >= ${v}`); break;
        case 'lt': where.push(Prisma.sql`${lhs} < ${v}`); break;
        case 'lte': where.push(Prisma.sql`${lhs} <= ${v}`); break;
        case 'contains': where.push(Prisma.sql`${lhs}::text ILIKE ${'%' + String(f.value) + '%'}`); break;
        case 'in': where.push(Prisma.sql`${lhs}::text = ANY(${(f.value as unknown[]).map(String)})`); break;
        default: fail('bad_filter', `Unknown operator ${f.op}`);
      }
    }
    const groupSql = groups.length ? Prisma.sql` GROUP BY ${Prisma.join(groups.map((g) => Prisma.raw(col(g).sql)))}` : Prisma.empty;
    const sortCol = spec.sort ? (spec.columns.includes(spec.sort.column) ? spec.sort.column : fail('bad_sort', 'Sort on a selected column')) : null;
    const orderSql = sortCol ? Prisma.raw(` ORDER BY "${sortCol}" ${spec.sort!.desc ? 'DESC' : 'ASC'}`) : Prisma.empty;
    const limit = Math.min(spec.limit ?? 1000, 10000);
    const q = Prisma.sql`SELECT ${Prisma.join(selects)} FROM ${Prisma.raw(ds.from)} WHERE ${Prisma.join(where, ' AND ')}${groupSql}${orderSql} LIMIT ${limit}`;
    const rows: any[] = await this.prisma.$queryRaw(q);
    // Money columns travel as integer strings (exact); quantities as numbers.
    const clean = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
      const isMoney = ds.columns[k]?.type === 'money';
      if (v === null || v === undefined) return [k, v];
      if (isMoney) return [k, (typeof v === 'object' && 'toFixed' in (v as any) ? (v as any).toFixed(0) : String(v))];
      return [k, typeof v === 'object' && 'toFixed' in (v as any) ? Number(v) : typeof v === 'bigint' ? v.toString() : v];
    })));
    const totals: Record<string, string | number> = {};
    for (const c of spec.columns) {
      const t = col(c).type;
      if (t === 'money') totals[c] = clean.reduce((s: bigint, r: any) => s + BigInt(String(r[c] ?? 0)), 0n).toString();
      if (t === 'number') totals[c] = Math.round(clean.reduce((s, r) => s + Number(r[c] ?? 0), 0) * 10000) / 10000;
    }
    return { columns: spec.columns.map((c) => ({ key: c, label: col(c).label, type: col(c).type })), rows: clean, totals, truncated: rows.length === limit };
  }
}
