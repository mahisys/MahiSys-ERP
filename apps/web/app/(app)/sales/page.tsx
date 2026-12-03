'use client';
import { useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, FieldBox, KpiCard, Modal, PageHeader, Pill, Row, StatusPill, Tabs, formatDate, formatMoney, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';
import type { DocRow, Quotation, SalesOrder } from '@/lib/types';
import { NewSalesOrder } from './NewSalesOrder';

type Tab = 'orders' | 'quotations' | 'enquiries';
interface Enquiry extends DocRow { customer_id: string; channel: string; required_by: string | null }

const OPEN_SO = ['accepted', 'in_production', 'ready', 'partially_dispatched', 'credit_hold'];

function NewEnquiry({ open, onClose }: { open: boolean; onClose: () => void }) {
  const customers = useLookup('customer');
  const items = useLookup('item');
  const plantId = usePlantId();
  const [f, setF] = useState({ customer_id: '', item_id: '', description: '', qty: '', uom: 'NOS', required_by: '' });
  const save = useAction<void>(() => '/sales/enquiries', {
    body: () => ({ plant_id: plantId, customer_id: f.customer_id, doc_date: istToday(), channel: 'manual', required_by: f.required_by || undefined, lines: [{ item_id: f.item_id || undefined, description: f.description || items.name(f.item_id), qty: Number(f.qty), uom: f.uom }] }),
    invalidate: ['/sales'],
    success: 'Enquiry logged. Sales has a quote task with its response clock.',
  });
  return (
    <Modal open={open} title="Log an enquiry" onClose={onClose} actions={<Button variant="primary" disabled={!f.customer_id || !(Number(f.qty) > 0) || (!f.item_id && !f.description) || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Save enquiry</Button>}>
      <Field label="Customer" id="enq-c">
        <Select id="enq-c" value={f.customer_id} onChange={(v) => setF({ ...f, customer_id: v })} options={customers.rows.map((c) => ({ value: c.id, label: c.name }))} />
      </Field>
      <Field label="Item (if it exists)" id="enq-i">
        <Select id="enq-i" value={f.item_id} onChange={(v) => setF({ ...f, item_id: v, uom: (items.map.get(v)?.uom as string) ?? f.uom })} options={items.rows.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} placeholder="New item / describe below" />
      </Field>
      <Field label="Description" id="enq-d">
        <input id="enq-d" className="inp" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label="Quantity" id="enq-q">
          <input id="enq-q" className="inp" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} />
        </Field>
        <Field label="Unit" id="enq-u">
          <input id="enq-u" className="inp" value={f.uom} onChange={(e) => setF({ ...f, uom: e.target.value })} />
        </Field>
        <Field label="Needed by" id="enq-r">
          <input id="enq-r" className="inp" type="date" value={f.required_by} onChange={(e) => setF({ ...f, required_by: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

export default function SalesPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) || 'orders');
  const [newEnq, setNewEnq] = useState(false);
  const [newSo, setNewSo] = useState(params.get('new') === 'order');
  const customers = useLookup('customer');
  const orders = useApi<Paged<SalesOrder>>('/sales/orders', { pageSize: 500, sort: '-doc_date' });
  const quotes = useApi<Paged<Quotation>>('/sales/quotations', { pageSize: 500, sort: '-doc_date' });
  const enquiries = useApi<Paged<Enquiry>>('/sales/enquiries', { pageSize: 500, sort: '-doc_date' });

  const k = useMemo(() => {
    const open = (orders.data?.data ?? []).filter((o) => OPEN_SO.includes(o.status));
    const value = open.reduce((s, o) => s + BigInt(o.total_paise), 0n);
    const qOpen = (quotes.data?.data ?? []).filter((q) => ['draft', 'sent'].includes(q.status));
    const eq = enquiries.data?.data ?? [];
    const qs = quotes.data?.data ?? [];
    return {
      open: open.length,
      value,
      atRisk: open.filter((o) => o.at_risk).length,
      hold: open.filter((o) => o.status === 'credit_hold').length,
      qOpen: qOpen.length,
      qValue: qOpen.reduce((s, q) => s + BigInt(q.total_paise), 0n),
      pipeline: { New: eq.filter((e) => e.status === 'open').length, Costing: eq.filter((e) => e.status === 'costing').length, Quoted: qs.filter((q) => q.status === 'sent').length, Won: qs.filter((q) => q.status === 'won').length },
    };
  }, [orders.data, quotes.data, enquiries.data]);

  const custCol = { key: 'customer', header: 'Customer', sort: 'customer_id', render: (r: { customer_name?: string | null }) => r.customer_name ?? '—' };
  const soCols: Column<SalesOrder>[] = [
    { key: 'doc_no', header: 'Order', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    custCol,
    { key: 'doc_date', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'promised', header: 'Promised', sort: 'promised_date', render: (r) => formatDate(r.promised_date) },
    { key: 'value', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'status', header: 'Status', sort: 'status', render: (r) => (r.at_risk ? <Pill tone="r">At risk</Pill> : <StatusPill status={r.status} />) },
  ];
  const qCols: Column<Quotation>[] = [
    { key: 'doc_no', header: 'Quotation', sort: 'doc_no', render: (r) => <b>{r.doc_no} · Rev {r.revision}</b> },
    custCol,
    { key: 'doc_date', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'valid', header: 'Valid until', render: (r) => formatDate(r.valid_until) },
    { key: 'value', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'status', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];
  const eCols: Column<Enquiry>[] = [
    { key: 'doc_no', header: 'Enquiry', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    custCol,
    { key: 'doc_date', header: 'Received', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'channel', header: 'Channel', render: (r) => r.channel },
    { key: 'req', header: 'Needed by', render: (r) => formatDate(r.required_by) },
    { key: 'status', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];

  return (
    <>
      <PageHeader title="Sales" sub="Enquiries, quotations and orders · every quote becomes the order without retyping" actions={<><Button onClick={() => setNewSo(true)}>+ New sales order</Button><Button variant="primary" onClick={() => setNewEnq(true)}>+ New enquiry</Button></>} />
      <Row>
        <KpiCard label="Open order book" value={formatMoney(k.value, { compact: true })} tone="b" note={`${k.open} open orders`} />
        <KpiCard label="Orders at risk" value={k.atRisk} tone={k.atRisk ? 'r' : 'g'} note={k.atRisk ? 'Delivery date may slip' : 'All on track'} />
        <KpiCard label="On credit hold" value={k.hold} tone={k.hold ? 'a' : 'g'} note={k.hold ? 'Waiting for Accounts approval' : 'None blocked'} />
        <KpiCard label="Quotes open" value={k.qOpen} tone="b" note={formatMoney(k.qValue, { compact: true })} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'orders', label: 'Sales orders' }, { key: 'quotations', label: 'Quotations' }, { key: 'enquiries', label: 'Enquiries' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'orders' && <ListCard<SalesOrder> title="Sales orders" path="/sales/orders" exportName="sales-orders" defaultSort="-doc_date" columns={soCols} searchPlaceholder="Search order no." onRowClick={(r) => router.push(`/sales/orders/${r.id}`)} />}
        {tab === 'quotations' && <ListCard<Quotation> title="Quotations" path="/sales/quotations" exportName="quotations" defaultSort="-doc_date" columns={qCols} searchPlaceholder="Search quotation no." onRowClick={(r) => router.push(`/sales/quotations/${r.id}`)} />}
        {tab === 'enquiries' && <ListCard<Enquiry> title="Enquiry register" path="/sales/enquiries" exportName="enquiries" defaultSort="-doc_date" columns={eCols} searchPlaceholder="Search enquiry no." onRowClick={(r) => router.push(`/sales/enquiries/${r.id}`)} />}
        <Card flex={2}>
          <CardTitle>Enquiry pipeline</CardTitle>
          <div style={{ display: 'flex', gap: 10 }}>
            {Object.entries(k.pipeline).map(([label, n]) => (
              <FieldBox key={label} label={label} valueClass={label === 'Won' ? 'g' : undefined} style={{ flex: 1, margin: 0 }}>
                {n}
              </FieldBox>
            ))}
          </div>
          <div className="ct" style={{ marginTop: 18 }}>Customers</div>
          {customers.rows.map((c) => {
            const open = (orders.data?.data ?? []).filter((o) => o.customer_id === c.id && OPEN_SO.includes(o.status));
            return (
              <div className="li" key={c.id}>
                <div>
                  <b>{c.name}</b>
                  <small>
                    {open.length} open orders · credit limit {formatMoney(c.credit_limit_paise as string, { compact: true })}
                  </small>
                </div>
                <b>{formatMoney(open.reduce((s, o) => s + BigInt(o.total_paise), 0n), { compact: true })}</b>
              </div>
            );
          })}
        </Card>
      </Row>
      <NewEnquiry open={newEnq} onClose={() => setNewEnq(false)} />
      {newSo && <NewSalesOrder open={newSo} onClose={() => setNewSo(false)} />}
    </>
  );
}
