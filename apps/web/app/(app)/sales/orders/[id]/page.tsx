'use client';
import { useParams, useRouter } from 'next/navigation';
import { Card, CardTitle, DocHeader, EmptyState, Pill, Row, StatusPill, Stepper, Table, formatDate, formatDateTime, formatMoney, formatQty, humanize, type Step } from '@mahisys/ui';
import { useApi, useLookup } from '@/lib/hooks';
import type { SalesOrder, WorkOrder } from '@/lib/types';

interface Timeline {
  order: SalesOrder;
  work_orders: WorkOrder[];
  invoices: { id: string; doc_no: string; doc_date: string; total_paise: string; einvoice_status: string; status: string }[];
  events: { id: string; type: string; occurred_at: string; payload: Record<string, unknown> }[];
}

/** Plain-language label for a domain event on the order timeline. */
function eventTitle(type: string, p: Record<string, unknown>): string {
  const doc = typeof p.doc_no === 'string' ? p.doc_no : '';
  const m: Record<string, string> = {
    'sales_order.accepted': 'Order accepted',
    'sales_order.credit_blocked': 'Held on credit',
    'sales_order.delivery_at_risk': 'Delivery date at risk',
    'work_order.drafted': `Work order ${doc} drafted`,
    'work_order.released': `Work order ${doc} released`,
    'work_order.completed': `Work order ${doc} completed`,
    'work_order.closed': `Work order ${doc} closed with actual cost`,
    'invoice.saved': `Invoice ${doc} saved`,
    'einvoice.irn_generated': 'IRN generated',
    'mrp.run_completed': 'MRP run completed',
  };
  return m[type] ?? humanize(type.replace('.', ' · '));
}

export default function SalesOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const t = useApi<Timeline>(`/sales/orders/${id}`);
  const customers = useLookup('customer');
  const items = useLookup('item');
  if (t.error) return <EmptyState title="Could not open this order">{(t.error as Error).message}</EmptyState>;
  if (!t.data) return <EmptyState title="Loading…" />;
  const { order: o, work_orders: wos, invoices, events } = t.data;
  const lines = o.lines ?? [];
  const qty = lines.reduce((s, l) => s + Number(l.qty), 0);
  const sent = lines.reduce((s, l) => s + Number(l.dispatched_qty), 0);
  const steps: Step[] = events
    .slice()
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    .map((e) => ({ key: e.id, title: eventTitle(e.type, e.payload), subtitle: typeof e.payload.reason === 'string' ? e.payload.reason : undefined, state: /blocked|risk|rejected/.test(e.type) ? 'bad' : 'ok', at: formatDateTime(e.occurred_at) }));

  return (
    <>
      <DocHeader
        icon="SO"
        title={`Sales order ${o.doc_no}`}
        sub={[customers.name(o.customer_id), `ordered ${formatDate(o.doc_date)}`, o.payment_terms ? `terms ${o.payment_terms}` : null].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={o.status} />
            {o.at_risk ? <Pill tone="r">Delivery at risk</Pill> : <Pill tone="g">On track</Pill>}
            <Pill tone="c">{`${formatQty(sent)} of ${formatQty(qty)} dispatched`}</Pill>
          </>
        }
        meta={[
          { label: 'Promised', value: formatDate(o.promised_date) },
          { label: 'Order value', value: formatMoney(o.total_paise) },
        ]}
      />
      <Row style={{ flex: 1 }}>
        <div className="f3" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <Card>
            <CardTitle>Order lines</CardTitle>
            <Table rowKey={(l) => l.id} rows={lines} columns={[
              { key: 'i', header: 'Item', render: (l) => <b>{items.name(l.item_id)}</b> },
              { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty, l.uom) },
              { key: 'r', header: 'Rate ₹', num: true, render: (l) => formatMoney(l.rate_paise, { plain: true }) },
              { key: 'd', header: 'Delivery', render: (l) => formatDate(l.delivery_date) },
              { key: 's', header: 'Dispatched', num: true, render: (l) => formatQty(l.dispatched_qty) },
            ]} />
          </Card>
          <Card>
            <CardTitle>Work orders</CardTitle>
            <Table rowKey={(w) => w.id} rows={wos} onRowClick={(w) => router.push(`/costing?wo=${w.id}`)} columns={[
              { key: 'n', header: 'Work order', render: (w) => <b>{w.doc_no}</b> },
              { key: 'i', header: 'Item', render: (w) => items.name(w.item_id) },
              { key: 'q', header: 'Good / planned', num: true, render: (w) => `${formatQty(w.good_qty)} / ${formatQty(w.qty, w.uom)}` },
              { key: 'p', header: 'Planned end', render: (w) => formatDate(w.planned_end) },
              { key: 's', header: 'Status', render: (w) => <StatusPill status={w.status} /> },
            ]} empty={<EmptyState title="No work orders yet" />} />
          </Card>
          <Card>
            <CardTitle>Invoices</CardTitle>
            <Table rowKey={(i) => i.id} rows={invoices} onRowClick={(i) => router.push(`/einvoice/${i.id}`)} columns={[
              { key: 'n', header: 'Invoice', render: (i) => <b>{i.doc_no}</b> },
              { key: 'd', header: 'Date', render: (i) => formatDate(i.doc_date) },
              { key: 'v', header: 'Value ₹', num: true, render: (i) => formatMoney(i.total_paise, { plain: true }) },
              { key: 'e', header: 'IRN status', render: (i) => <StatusPill status={i.einvoice_status} /> },
            ]} empty={<EmptyState title="Not invoiced yet" />} />
          </Card>
        </div>
        <Card flex={2}>
          <CardTitle>Order timeline</CardTitle>
          {steps.length ? <Stepper steps={steps} /> : <EmptyState title="No events yet" />}
        </Card>
      </Row>
    </>
  );
}
