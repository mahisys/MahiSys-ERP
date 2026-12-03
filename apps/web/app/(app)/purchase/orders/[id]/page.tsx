'use client';
/** Purchase order: lines with received and billed quantities, send / acknowledgement, and the next step (GRN, bill, payment). */
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, ListItem, Modal, Pill, Row, StatusPill, Table, formatDate, formatDayMonth, formatMoney, formatQty, humanize } from '@mahisys/ui';
import { Field } from '@/components/Field';
import { can, istToday, useAction, useApi, useMe } from '@/lib/hooks';
import { RECEIVABLE_PO, n, type PoDetail } from '../../shared';

function matchTone(s: string) {
  return s === 'matched' ? 'g' : s === 'mismatch' ? 'r' : 'a';
}

function Acknowledge({ po, open, onClose }: { po: PoDetail; open: boolean; onClose: () => void }) {
  const firstDue = po.lines.map((l) => l.due_date.slice(0, 10)).sort()[0] ?? istToday();
  const [date, setDate] = useState(firstDue);
  const save = useAction<void>(() => `/purchase/orders/${po.id}/acknowledge`, {
    body: () => ({ committed_date: date || undefined }),
    invalidate: ['/purchase'],
    success: date ? `Acknowledgement recorded. The vendor commits to ${formatDayMonth(date)}.` : 'Acknowledgement recorded.',
  });
  return (
    <Modal open={open} title={`Vendor acknowledged ${po.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>{save.isPending ? 'Saving…' : 'Save acknowledgement'}</Button>}>
      <div className="note" style={{ marginBottom: 10 }}>Record that {po.vendor_name ?? 'the vendor'} has accepted the PO (phone, WhatsApp or email) and the delivery date they promise.</div>
      <Field label="Delivery date the vendor commits to" id="ack-d"><input id="ack-d" className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      {date && date > firstDue && <div className="note pa">This is later than the PO due date ({formatDate(firstDue)}). Planning will see the new date.</div>}
    </Modal>
  );
}

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const [ack, setAck] = useState(false);
  const q = useApi<PoDetail>(`/purchase/orders/${id}`);
  const send = useAction<void>(() => `/purchase/orders/${id}/send`, { body: () => ({}), invalidate: ['/purchase'], success: 'PO sent to the vendor. Acknowledgement and delivery reminders are set.' });

  if (q.error) return <EmptyState title="Could not open this purchase order">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const d = q.data;
  const seeBills = can(me.data, 'vendor_bill', 'view');
  const openQty = d.lines.some((l) => n(l.qty) - n(l.received_qty) > 1e-9);
  const canReceive = can(me.data, 'grn', 'create') && RECEIVABLE_PO.includes(d.status) && openQty;
  const canBill = can(me.data, 'vendor_bill', 'create') && d.grns.length > 0 && d.lines.some((l) => n(l.received_qty) - n(l.billed_qty) > 1e-9);
  const edit = can(me.data, 'purchase_order', 'edit');
  const firstDue = d.lines.map((l) => l.due_date).sort()[0];

  return (
    <>
      <DocHeader
        icon="PO"
        title={`Purchase order ${d.doc_no}`}
        sub={[d.vendor_name, `dated ${formatDate(d.doc_date)}`, firstDue ? `due ${formatDate(firstDue)}` : null, d.payment_terms ? `payment ${d.payment_terms}` : null].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={d.status} />
            {d.status === 'pending_approval' && <Pill tone="a">Waiting for approval (Dashboard → Approvals)</Pill>}
            {d.acknowledged_at && <Pill tone="c">{`Acknowledged ${formatDayMonth(d.acknowledged_at)}`}</Pill>}
            {d.committed_date && <Pill tone="g">{`Vendor commits ${formatDayMonth(d.committed_date)}`}</Pill>}
            {d.source_type && <Pill tone="n">{`From ${humanize(d.source_type).toLowerCase()}`}</Pill>}
          </>
        }
        actions={
          <>
            <Button onClick={() => window.print()}>Print</Button>
            {edit && d.status === 'approved' && <Button disabled={send.isPending} onClick={() => send.mutate()}>Send to vendor</Button>}
            {edit && d.status === 'sent' && <Button onClick={() => setAck(true)}>Record acknowledgement</Button>}
            {canBill && <Button onClick={() => router.push(`/purchase/bills/new?vendor=${d.vendor_id}&po=${d.id}`)}>Enter vendor bill</Button>}
            {canReceive && <Button variant="primary" onClick={() => router.push(`/stores/grns/new?po=${d.id}`)}>Receive goods (GRN)</Button>}
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle action={formatMoney(d.total_paise)}>Lines</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={d.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <div style={{ minWidth: 150 }}><b>{l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{l.item_name}</small></div> },
              { key: 'q', header: 'Ordered', num: true, render: (l) => formatQty(l.qty, l.uom) },
              { key: 'r', header: 'Received', num: true, render: (l) => (n(l.received_qty) ? formatQty(l.received_qty, l.uom) : '—') },
              ...(seeBills ? [{ key: 'b', header: 'Billed', num: true, render: (l: PoDetail['lines'][number]) => (l.billed_qty ? formatQty(l.billed_qty, l.uom) : '—') }] : []),
              { key: 'rt', header: 'Rate ₹', num: true, render: (l) => formatMoney(l.rate_paise, { plain: true }) },
              { key: 'g', header: 'GST', num: true, render: (l) => `${n(l.gst_percent)}%` },
              { key: 'd', header: 'Due', render: (l) => formatDate(l.due_date) },
            ]}
          />
          <div style={{ marginTop: 14, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <FieldBox label="Order value" style={{ flex: '1 1 140px', margin: 0 }}>{formatMoney(d.total_paise)} + GST</FieldBox>
            <FieldBox label="Payment terms" style={{ flex: '1 1 140px', margin: 0 }}>{d.payment_terms ?? '—'}</FieldBox>
          </div>
        </Card>
        <Card flex={2}>
          <CardTitle>Goods received</CardTitle>
          {d.grns.length === 0 && <EmptyState title="Nothing received yet">{canReceive ? 'Use “Receive goods” when the vehicle is unloaded.' : undefined}</EmptyState>}
          {d.grns.map((g) => (
            <ListItem key={g.id} onClick={() => router.push(`/stores/grns/${g.id}`)} title={g.doc_no} subtitle={[formatDate(g.doc_date), g.vendor_invoice_no ? `challan ${g.vendor_invoice_no}` : null].filter(Boolean).join(' · ')} right={<StatusPill status={g.status} />} />
          ))}
          {seeBills && (
            <>
              <div className="ct" style={{ marginTop: 14 }}>Vendor bills</div>
              {d.bills.length === 0 && <EmptyState title="No bill booked yet" />}
              {d.bills.map((b) => (
                <ListItem key={b.id} onClick={() => router.push(`/purchase/bills/${b.id}`)} title={`${b.doc_no} · ${formatMoney(b.total_paise, { compact: true })}`} subtitle={`Their invoice ${b.vendor_invoice_no} · ${humanize(b.status)}`} right={<Pill tone={matchTone(b.match_status)}>{b.match_status === 'mismatch' ? 'Mismatch · on hold' : humanize(b.match_status)}</Pill>} />
              ))}
            </>
          )}
        </Card>
      </Row>
      {ack && <Acknowledge po={d} open={ack} onClose={() => setAck(false)} />}
    </>
  );
}
