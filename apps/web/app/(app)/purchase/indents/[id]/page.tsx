'use client';
import { useParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, ListItem, Pill, Row, StatusPill, Table, formatDate, formatMoney, formatQty, humanize } from '@mahisys/ui';
import { can, useApi, useMe } from '@/lib/hooks';
import { n, type IndentDetail } from '../../shared';

/** Indent: what is asked for, how much is already on order, and the POs raised against it. */
export default function IndentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const q = useApi<IndentDetail>(`/purchase/indents/${id}`);
  if (q.error) return <EmptyState title="Could not open this indent">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const d = q.data;
  const open = d.lines.filter((l) => n(l.qty) - n(l.ordered_qty) > 1e-9);
  const canOrder = can(me.data, 'purchase_order', 'create') && d.status === 'approved' && open.length > 0;
  return (
    <>
      <DocHeader
        icon="IN"
        title={`Indent ${d.doc_no}`}
        sub={[humanize(d.origin), `raised ${formatDate(d.doc_date)}`, d.required_by ? `needed by ${formatDate(d.required_by)}` : null].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={d.status} />
            {d.status === 'pending_approval' && <Pill tone="a">Waiting for approval (Dashboard → Approvals)</Pill>}
            <Pill tone="b">{`Estimated ${formatMoney(d.value_paise, { compact: true })}`}</Pill>
          </>
        }
        actions={
          <>
            <Button onClick={() => router.push('/purchase')}>Back to purchase</Button>
            {canOrder && <Button variant="primary" onClick={() => router.push(`/purchase/orders/new?indent=${d.id}`)}>Make PO</Button>}
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>Items asked for</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={d.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <div style={{ minWidth: 150 }}><b>{l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{l.item_name}</small></div> },
              { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty, l.uom) },
              { key: 'o', header: 'On order', num: true, render: (l) => (n(l.ordered_qty) ? formatQty(l.ordered_qty, l.uom) : '—') },
              { key: 'r', header: 'Est. rate ₹', num: true, render: (l) => formatMoney(l.est_rate_paise, { plain: true }) },
            ]}
          />
          {d.status === 'approved' && open.length > 0 && !can(me.data, 'purchase_order', 'create') && <div className="note pb" style={{ marginTop: 10 }}>Purchase will raise the PO for the open items.</div>}
        </Card>
        <Card flex={2}>
          <CardTitle>Purchase orders raised</CardTitle>
          {d.orders.length === 0 && <EmptyState title="No PO yet">{d.status === 'approved' ? 'Use “Make PO”, or send an RFQ from the purchase screen to compare vendors first.' : undefined}</EmptyState>}
          {d.orders.map((o) => (
            <ListItem key={o.id} onClick={() => router.push(`/purchase/orders/${o.id}`)} title={o.doc_no} subtitle={`${o.vendor_name ?? '—'} · ${formatDate(o.doc_date)} · ${formatMoney(o.total_paise, { compact: true })}`} right={<StatusPill status={o.status} />} />
          ))}
        </Card>
      </Row>
    </>
  );
}
