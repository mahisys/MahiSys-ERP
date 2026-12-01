'use client';
import { useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, KpiCard, ListItem, PageHeader, Pill, Row, StatusPill, Tabs, formatDate, formatDayMonth, formatMoney, humanize, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import type { Paged } from '@/lib/api';
import { useAction, useApi, useLookup, can, useMe } from '@/lib/hooks';
import type { DocRow } from '@/lib/types';

interface Indent extends DocRow { origin: string; required_by: string | null; value_paise: string }
interface Po extends DocRow { vendor_id: string; total_paise: string; committed_date: string | null; acknowledged_at: string | null; payment_terms: string | null }
interface Bill extends DocRow { vendor_id: string; vendor_invoice_no: string; total_paise: string; due_date: string; match_status: string; paid_paise: string; kind: string; match_result: Record<string, unknown> }
interface Proposal { bill_id: string; doc_no: string; vendor: string; msme: string | null; due_date: string; open_paise: string }

type Tab = 'orders' | 'indents' | 'bills';
const OPEN_PO = ['draft', 'pending_approval', 'approved', 'sent', 'acknowledged', 'partially_received'];

function matchTone(s: string) {
  return s === 'matched' ? 'g' : s === 'mismatch' ? 'r' : s === 'released' ? 'c' : 'a';
}

export default function PurchasePage() {
  const [tab, setTab] = useState<Tab>('orders');
  const vendors = useLookup('vendor');
  const me = useMe();
  const pos = useApi<Paged<Po>>('/purchase/orders', { pageSize: 500, sort: '-doc_date' });
  const indents = useApi<Paged<Indent>>('/purchase/indents', { pageSize: 500, sort: '-doc_date' });
  const bills = useApi<Paged<Bill>>('/purchase/bills', { pageSize: 500, sort: 'due_date' });
  const proposal = useApi<Proposal[]>('/purchase/payment-proposal');
  const send = useAction<string>((id) => `/purchase/orders/${id}/send`, { body: () => ({}), invalidate: ['/purchase'], success: 'PO sent to the vendor. Acknowledgement and delivery reminders are set.' });
  const release = useAction<string>((id) => `/purchase/bills/${id}/release`, { body: () => ({ note: 'Released from purchase screen' }), invalidate: ['/purchase', '/finance'], success: 'Bill released for payment.' });

  const k = useMemo(() => {
    const open = (pos.data?.data ?? []).filter((p) => OPEN_PO.includes(p.status));
    const ind = (indents.data?.data ?? []).filter((i) => !['ordered', 'closed', 'cancelled'].includes(i.status));
    const mism = (bills.data?.data ?? []).filter((b) => b.match_status === 'mismatch');
    const msme = (proposal.data ?? []).filter((p) => p.msme);
    return { open, ind, mism, msme, msmeValue: msme.reduce((s, p) => s + BigInt(p.open_paise), 0n) };
  }, [pos.data, indents.data, bills.data, proposal.data]);

  const vendorCol = { key: 'vendor', header: 'Vendor', sort: 'vendor_id', render: (r: { vendor_id: string }) => vendors.name(r.vendor_id) };
  const poCols: Column<Po>[] = [
    { key: 'n', header: 'PO', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    vendorCol,
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'c', header: 'Committed', render: (r) => formatDate(r.committed_date) },
    { key: 'v', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 's', header: 'Status', sort: 'status', render: (r) => (r.status === 'approved' && can(me.data, 'purchase_order', 'edit') ? <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}><StatusPill status={r.status} /><Button small onClick={(e) => { e.stopPropagation(); send.mutate(r.id); }}>Send</Button></span> : <StatusPill status={r.status} />) },
  ];
  const indCols: Column<Indent>[] = [
    { key: 'n', header: 'Indent', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'o', header: 'Origin', sort: 'origin', render: (r) => humanize(r.origin) },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'rb', header: 'Needed by', render: (r) => formatDate(r.required_by) },
    { key: 'v', header: 'Value ₹', num: true, sort: 'value_paise', render: (r) => formatMoney(r.value_paise, { plain: true }) },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];
  const billCols: Column<Bill>[] = [
    { key: 'n', header: 'Bill', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    vendorCol,
    { key: 'i', header: 'Vendor invoice', render: (r) => r.vendor_invoice_no },
    { key: 'due', header: 'Due', sort: 'due_date', render: (r) => formatDate(r.due_date) },
    { key: 'v', header: 'Amount ₹', num: true, render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'm', header: 'PO · GRN · bill', sort: 'match_status', render: (r) => <Pill tone={matchTone(r.match_status)}>{r.match_status === 'mismatch' ? 'Mismatch · on hold' : humanize(r.match_status)}</Pill> },
    { key: 'a', header: '', render: (r) => (r.match_status === 'mismatch' && can(me.data, 'vendor_bill', 'approve') ? <Button small onClick={(e) => { e.stopPropagation(); release.mutate(r.id); }}>Release</Button> : null) },
  ];

  return (
    <>
      <PageHeader title="Purchase" sub="Indents, purchase orders and vendor bills with three-way match" />
      <Row>
        <KpiCard label="Indents to act on" value={k.ind.length} tone="a" note={`${(indents.data?.data ?? []).filter((i) => i.origin !== 'manual').length} raised by MRP or reorder`} />
        <KpiCard label="Open purchase orders" value={k.open.length} tone="b" note={formatMoney(k.open.reduce((s, p) => s + BigInt(p.total_paise), 0n), { compact: true })} />
        <KpiCard label="Bills with mismatch" value={k.mism.length} tone={k.mism.length ? 'r' : 'g'} note={k.mism.length ? 'Held until purchase resolves' : 'All bills matched'} />
        <KpiCard label="MSME dues in 15 days" value={formatMoney(k.msmeValue, { compact: true })} tone="a" note={`${k.msme.length} bills · paid first`} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'orders', label: 'Purchase orders' }, { key: 'indents', label: 'Indents' }, { key: 'bills', label: 'Vendor bills' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'orders' && <ListCard<Po> title="Purchase orders" path="/purchase/orders" exportName="purchase-orders" defaultSort="-doc_date" columns={poCols} searchPlaceholder="Search PO no." />}
        {tab === 'indents' && <ListCard<Indent> title="Indents" path="/purchase/indents" exportName="indents" defaultSort="-doc_date" columns={indCols} searchPlaceholder="Search indent no." />}
        {tab === 'bills' && <ListCard<Bill> title="Vendor bills" path="/purchase/bills" exportName="vendor-bills" defaultSort="due_date" columns={billCols} searchPlaceholder="Search bill or invoice no." />}
        <Card flex={2}>
          <CardTitle action={String(proposal.data?.length ?? 0)}>Payment proposal — next 15 days</CardTitle>
          {(proposal.data ?? []).length === 0 && <EmptyState title="Nothing due in the next 15 days" />}
          {(proposal.data ?? []).map((p) => (
            <ListItem
              key={p.bill_id}
              title={`${p.vendor}${p.msme ? '' : ''}`}
              subtitle={`${p.doc_no} · due ${formatDayMonth(p.due_date)}`}
              right={
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {p.msme && <Pill tone="b">MSME</Pill>}
                  <b>{formatMoney(p.open_paise, { compact: true })}</b>
                </span>
              }
            />
          ))}
          <div className="ct" style={{ marginTop: 18 }}>Indents to act on</div>
          {k.ind.length === 0 && <EmptyState title="No open indents" />}
          {k.ind.slice(0, 5).map((i) => (
            <ListItem key={i.id} title={i.doc_no} subtitle={`${humanize(i.origin)} · ${formatMoney(i.value_paise, { compact: true })}`} right={<StatusPill status={i.status} />} />
          ))}
        </Card>
      </Row>
    </>
  );
}
