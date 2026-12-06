'use client';
/** GRN: what was received, lot and heat numbers, inspection status, and the next step (vendor bill). */
import { useParams, useRouter } from 'next/navigation';
import { mulQtyRate } from '@mahisys/domain';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, StatusPill, Table, formatDate, formatMoney, formatQty } from '@mahisys/ui';
import { can, useApi, useLookup, useMe } from '@/lib/hooks';
import { n, qcLabel, qcTone, type GrnDetail } from '../../../purchase/shared';

export default function GrnPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const warehouses = useLookup('warehouse');
  const q = useApi<GrnDetail>(`/stores/grns/${id}`);
  if (q.error) return <EmptyState title="Could not open this GRN">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const d = q.data;
  const pos = [...new Map(d.lines.filter((l) => l.po_id).map((l) => [l.po_id!, l.po_no!])).entries()];
  const held = d.lines.filter((l) => l.qc_status === 'hold');
  const canBill = can(me.data, 'vendor_bill', 'create');
  return (
    <>
      <DocHeader
        icon="GRN"
        title={`Goods receipt ${d.doc_no}`}
        sub={[d.vendor_name, `received ${formatDate(d.doc_date)}`, d.vendor_invoice_no ? `challan ${d.vendor_invoice_no}` : null].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={d.status} />
            {held.length > 0 && <Pill tone="a">{`${held.length} line${held.length === 1 ? '' : 's'} waiting for inspection`}</Pill>}
          </>
        }
        actions={
          <>
            <Button onClick={() => router.push('/stores')}>Back to stores</Button>
            {pos.map(([poId, poNo]) => can(me.data, 'purchase_order', 'view') && <Button key={poId} onClick={() => router.push(`/purchase/orders/${poId}`)}>{`Open ${poNo}`}</Button>)}
            {canBill && <Button variant="primary" onClick={() => router.push(`/purchase/bills/new?vendor=${d.vendor_id}&grn=${d.id}`)}>Enter vendor bill</Button>}
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>Lines</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={d.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <div style={{ minWidth: 150 }}><b>{l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{l.item_name}{l.po_no ? ` · ${l.po_no}` : ''}</small></div> },
              { key: 'h', header: 'Heat no.', render: (l) => l.heat_no ?? '—' },
              { key: 'o', header: 'Ordered', num: true, render: (l) => (n(l.ordered_qty) ? formatQty(l.ordered_qty, l.uom) : '—') },
              { key: 'r', header: 'Received', num: true, render: (l) => formatQty(l.received_qty, l.uom) },
              { key: 'a', header: 'Accepted', num: true, render: (l) => formatQty(l.accepted_qty, l.uom) },
              { key: 'x', header: 'Rejected', num: true, render: (l) => (n(l.rejected_qty) ? formatQty(l.rejected_qty, l.uom) : '—') },
              { key: 'q', header: 'Inspection', render: (l) => <Pill tone={qcTone(l.qc_status)}>{qcLabel(l.qc_status)}</Pill> },
            ]}
          />
          {held.length > 0 && <div className="note pa" style={{ marginTop: 10 }}>Held lines cannot be issued or billed in full until Quality records the inspection.</div>}
        </Card>
        <Card flex={2}>
          <CardTitle>Receipt</CardTitle>
          <FieldBox label="Store">{warehouses.name(d.warehouse_id)}</FieldBox>
          <FieldBox label="Value at PO rate">{formatMoney(d.lines.reduce((s, l) => s + mulQtyRate(n(l.received_qty), BigInt(l.rate_paise)), 0n))}</FieldBox>
          <FieldBox label="Vendor invoice / challan">{d.vendor_invoice_no ?? '—'}</FieldBox>
        </Card>
      </Row>
    </>
  );
}
