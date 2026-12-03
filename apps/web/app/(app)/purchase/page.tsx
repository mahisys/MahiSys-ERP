'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { rupeesToPaise } from '@mahisys/domain';
import { Button, Card, CardTitle, EmptyState, ListItem, Modal, PageHeader, Pill, ProgressBar, Row, StatusPill, Table, Tabs, formatDate, formatDayMonth, formatMoney, humanize, unitLabel, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { addDaysStr, can, istToday, useAction, useApi, useLookup, useMe, usePlantId } from '@/lib/hooks';
import type { DocRow } from '@/lib/types';
import { NewIndent } from './NewIndent';

interface Indent extends DocRow { origin: string; required_by: string | null; value_paise: string }
interface Po extends DocRow { vendor_id: string; total_paise: string; committed_date: string | null; acknowledged_at: string | null; payment_terms: string | null }
interface Bill extends DocRow { vendor_id: string; vendor_invoice_no: string; total_paise: string; due_date: string; match_status: string; paid_paise: string; kind: string }
interface Proposal { bill_id: string; doc_no: string; vendor: string; msme: string | null; due_date: string; open_paise: string }
interface Rfq extends DocRow { indent_id: string | null; deadline: string; vendor_ids: string[]; lines: { item_id: string; qty: number | string }[] }
interface QuoteRow { vendor_id: string; vendor: string; msme: string | null; rate_paise: string; freight_paise: string; landed_paise: string; lead_time_days: number; on_time_percent: number | null; quality_percent: number | null; score: number }
interface Comparison { item_id: string; item_code: string; qty: number; quotes: QuoteRow[]; recommended_vendor_id: string | null; reason: string; missing: string[] }

type Tab = 'orders' | 'indents' | 'bills' | 'rfqs';
const OPEN_PO = ['draft', 'pending_approval', 'approved', 'sent', 'acknowledged', 'partially_received'];
const pct = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

function matchTone(s: string) {
  return s === 'matched' ? 'g' : s === 'mismatch' ? 'r' : s === 'released' ? 'c' : 'a';
}

function NewRfq({ open, onClose, onCreated, indents }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; indents: Indent[] }) {
  const items = useLookup('item');
  const vendors = useLookup('vendor');
  const [f, setF] = useState({ item_id: '', qty: '', deadline: addDaysStr(istToday(), 3), indent_id: '', vendor_ids: [] as string[] });
  const save = useAction<void, Rfq>(() => '/purchase/rfqs', {
    body: () => ({ indent_id: f.indent_id || undefined, deadline: f.deadline, vendor_ids: f.vendor_ids, lines: [{ item_id: f.item_id, qty: Number(f.qty) }] }),
    invalidate: ['/purchase'],
    success: (r) => `${r.doc_no} sent to ${f.vendor_ids.length} vendors. Quotes are due ${formatDayMonth(f.deadline)}.`,
  });
  const toggle = (id: string) => setF({ ...f, vendor_ids: f.vendor_ids.includes(id) ? f.vendor_ids.filter((x) => x !== id) : [...f.vendor_ids, id] });
  return (
    <Modal open={open} title="New request for quotation" onClose={onClose} actions={<Button variant="primary" disabled={!f.item_id || !(Number(f.qty) > 0) || !f.vendor_ids.length || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => { onCreated(r.id); onClose(); } })}>Send RFQ</Button>}>
      <Field label="Item" id="r-i"><Select id="r-i" value={f.item_id} onChange={(v) => setF({ ...f, item_id: v })} options={items.rows.filter((i) => i.make_or_buy !== 'make').map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }))} /></Field>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label={`Quantity${f.item_id ? ` (${unitLabel(String(items.map.get(f.item_id)?.uom ?? ''))})` : ''}`} id="r-q"><input id="r-q" className="inp" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
        <Field label="Quotes due by" id="r-d"><input id="r-d" className="inp" type="date" value={f.deadline} onChange={(e) => setF({ ...f, deadline: e.target.value })} /></Field>
      </div>
      <Field label="Raised from indent (optional)" id="r-n"><Select id="r-n" value={f.indent_id} onChange={(v) => setF({ ...f, indent_id: v })} options={indents.map((i) => ({ value: i.id, label: `${i.doc_no} · ${humanize(i.origin)}` }))} placeholder="None" /></Field>
      <div className="lbl">Vendors to ask</div>
      {vendors.rows.map((v) => (
        <label key={v.id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 40, fontSize: 14 }}>
          <input type="checkbox" checked={f.vendor_ids.includes(v.id)} onChange={() => toggle(v.id)} /> {v.name} {v.msme_category ? <Pill tone="b">MSME</Pill> : null}
        </label>
      ))}
    </Modal>
  );
}

function EnterQuote({ rfq, open, onClose }: { rfq: Rfq; open: boolean; onClose: () => void }) {
  const items = useLookup('item');
  const vendors = useLookup('vendor');
  const [f, setF] = useState({ vendor_id: '', item_id: rfq.lines[0]?.item_id ?? '', rate: '', lead: '', freight: '' });
  let rate: bigint | null = null;
  let freight: bigint | null = 0n;
  try { rate = f.rate ? rupeesToPaise(f.rate) : null; } catch { rate = null; }
  try { freight = f.freight ? rupeesToPaise(f.freight) : 0n; } catch { freight = null; }
  const save = useAction<void>(() => `/purchase/rfqs/${rfq.id}/quotes`, {
    body: () => ({ vendor_id: f.vendor_id, item_id: f.item_id, rate_paise: rate!.toString(), lead_time_days: Number(f.lead), freight_paise: freight!.toString() }),
    invalidate: ['/purchase/rfqs'],
    success: 'Quote recorded. The comparison is updated.',
  });
  return (
    <Modal open={open} title={`Enter a quote · ${rfq.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={!f.vendor_id || !f.item_id || !rate || rate <= 0n || freight === null || f.lead === '' || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setF({ ...f, vendor_id: '', rate: '', lead: '', freight: '' }); onClose(); } })}>Save quote</Button>}>
      <Field label="Vendor" id="q-v"><Select id="q-v" value={f.vendor_id} onChange={(v) => setF({ ...f, vendor_id: v })} options={rfq.vendor_ids.map((id) => ({ value: id, label: vendors.name(id) }))} /></Field>
      <Field label="Item" id="q-i"><Select id="q-i" value={f.item_id} onChange={(v) => setF({ ...f, item_id: v })} options={rfq.lines.map((l) => ({ value: l.item_id, label: items.name(l.item_id) }))} /></Field>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label={`Rate ₹ per ${unitLabel(String(items.map.get(f.item_id)?.uom ?? 'unit'))}`} id="q-r"><input id="q-r" className="inp" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="78.50" /></Field>
        <Field label="Lead time (days)" id="q-l"><input id="q-l" className="inp" inputMode="numeric" value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Freight ₹ (total)" id="q-f"><input id="q-f" className="inp" inputMode="decimal" value={f.freight} onChange={(e) => setF({ ...f, freight: e.target.value })} placeholder="0" /></Field>
      </div>
    </Modal>
  );
}

function VendorCard({ q, recommended, uom }: { q: QuoteRow; recommended: boolean; uom: string }) {
  const onTime = pct(q.on_time_percent);
  const quality = pct(q.quality_percent);
  return (
    <div className="card f1" style={recommended ? { border: '2px solid #1800AD' } : undefined}>
      <div className="ct" style={{ marginBottom: 6 }}>
        <span>{q.vendor}</span>
        <Pill tone={recommended ? 'b' : 'n'}>{recommended ? 'Recommended' : 'Quote received'}</Pill>
      </div>
      <div className="kv">
        {formatMoney(q.rate_paise, { decimals: 2 })} <small>per {unitLabel(uom)}</small>
      </div>
      <div className="li">
        <span>Lead time</span>
        <b>{q.lead_time_days} days</b>
      </div>
      <div className="li" style={{ border: 'none', paddingBottom: 4 }}>
        <span>On-time delivery</span>
        <b>{onTime === null ? '—' : `${onTime}%`}</b>
      </div>
      <ProgressBar percent={onTime ?? 0} tone={onTime !== null && onTime < 80 ? 'amber' : 'default'} label={`${q.vendor} on-time delivery`} />
      <div className="li" style={{ border: 'none', paddingBottom: 4 }}>
        <span>Quality acceptance</span>
        <b>{quality === null ? '—' : `${quality}%`}</b>
      </div>
      <ProgressBar percent={quality ?? 0} tone={quality !== null && quality < 90 ? 'amber' : 'default'} label={`${q.vendor} quality acceptance`} />
      <div className="sub" style={{ fontSize: 12.5, marginTop: 8 }}>
        Landed {formatMoney(q.landed_paise)}{BigInt(q.freight_paise) ? ` incl. freight ${formatMoney(q.freight_paise)}` : ''} · score {q.score}
      </div>
    </div>
  );
}

export default function PurchasePage() {
  const me = useMe();
  const router = useRouter();
  const plantId = usePlantId();
  const items = useLookup('item');
  const [tab, setTab] = useState<Tab>('orders');
  const [rfqId, setRfqId] = useState<string | null>(null);
  const [newRfq, setNewRfq] = useState(false);
  const [quote, setQuote] = useState(false);
  const [newIndent, setNewIndent] = useState(false);
  const rfqs = useApi<Paged<Rfq>>('/purchase/rfqs', { pageSize: 50, sort: '-created_at' });
  const pos = useApi<Paged<Po>>('/purchase/orders', { pageSize: 500, sort: '-doc_date' });
  const indents = useApi<Paged<Indent>>('/purchase/indents', { pageSize: 500, sort: '-doc_date' });
  const proposal = useApi<Proposal[]>('/purchase/payment-proposal');
  const rfq = rfqs.data?.data.find((r) => r.id === rfqId) ?? rfqs.data?.data.find((r) => r.status === 'open') ?? rfqs.data?.data[0];
  const cmp = useApi<Comparison[]>(rfq ? `/purchase/rfqs/${rfq.id}/comparison` : null);
  const send = useAction<string>((id) => `/purchase/orders/${id}/send`, { body: () => ({}), invalidate: ['/purchase'], success: 'PO sent to the vendor. Acknowledgement and delivery reminders are set.' });
  const release = useAction<string>((id) => `/purchase/bills/${id}/release`, { body: () => ({ note: 'Released from purchase screen' }), invalidate: ['/purchase', '/finance'], success: 'Bill released for payment.' });
  const award = useAction<string, { doc_no: string }>(() => `/purchase/rfqs/${rfq?.id}/award`, { body: (vendorId) => ({ vendor_id: vendorId, plant_id: plantId }), invalidate: ['/purchase'], success: (r) => `${r.doc_no} created from the quote. It follows the approval matrix.` });

  const line = cmp.data?.[0];
  const best = line?.quotes.find((q) => q.vendor_id === line.recommended_vendor_id);
  const uom = String(items.map.get(line?.item_id ?? '')?.uom ?? '');
  const openPos = useMemo(() => (pos.data?.data ?? []).filter((p) => OPEN_PO.includes(p.status)).slice(0, 6), [pos.data]);
  const openIndents = (indents.data?.data ?? []).filter((i) => !['ordered', 'closed', 'cancelled'].includes(i.status));
  const sourceIndent = rfq?.indent_id ? indents.data?.data.find((i) => i.id === rfq.indent_id) : undefined;

  const poCols: Column<Po>[] = [
    { key: 'n', header: 'PO', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'vendor', header: 'Vendor', sort: 'vendor_id', render: (r) => r.vendor_name ?? '—' },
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
    { key: 'vendor', header: 'Vendor', sort: 'vendor_id', render: (r) => r.vendor_name ?? '—' },
    { key: 'i', header: 'Vendor invoice', render: (r) => r.vendor_invoice_no },
    { key: 'due', header: 'Due', sort: 'due_date', render: (r) => formatDate(r.due_date) },
    { key: 'v', header: 'Amount ₹', num: true, render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'm', header: 'PO · GRN · bill', sort: 'match_status', render: (r) => <Pill tone={matchTone(r.match_status)}>{r.match_status === 'mismatch' ? 'Mismatch · on hold' : humanize(r.match_status)}</Pill> },
    { key: 'a', header: '', render: (r) => (r.match_status === 'mismatch' && can(me.data, 'vendor_bill', 'approve') ? <Button small onClick={(e) => { e.stopPropagation(); release.mutate(r.id); }}>Release</Button> : r.kind === 'debit_note' ? <Pill tone="c">Debit note</Pill> : r.match_status === 'matched' && can(me.data, 'vendor_bill', 'create') ? <Button small onClick={(e) => { e.stopPropagation(); router.push(`/notes/debit/new?bill=${r.id}`); }}>Debit note</Button> : null) },
  ];
  const rfqCols: Column<Rfq>[] = [
    { key: 'n', header: 'RFQ', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'i', header: 'Items', render: (r) => r.lines.map((l) => items.name(l.item_id)).join(', ') },
    { key: 'v', header: 'Vendors', num: true, render: (r) => r.vendor_ids.length },
    { key: 'd', header: 'Quotes due', sort: 'deadline', render: (r) => formatDate(r.deadline) },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status === 'awarded' ? 'closed' : r.status} label={humanize(r.status)} /> },
  ];

  return (
    <>
      <PageHeader
        title={rfq ? `Quote comparison · ${rfq.doc_no}` : 'Purchase'}
        sub={
          rfq && line
            ? [`${items.name(line.item_id)} · ${line.qty.toLocaleString('en-IN')} ${unitLabel(uom)}`, sourceIndent ? `raised from indent ${sourceIndent.doc_no}` : null, `quotes due ${formatDayMonth(rfq.deadline)}`, sourceIndent?.required_by ? `needed by ${formatDayMonth(sourceIndent.required_by)}` : null, humanize(rfq.status).toLowerCase()].filter(Boolean).join(' · ')
            : 'Indents, RFQs, purchase orders and vendor bills with three-way match'
        }
        actions={
          <>
            {(rfqs.data?.data.length ?? 0) > 1 && (
              <select className="inp" style={{ width: 160 }} aria-label="RFQ" value={rfq?.id ?? ''} onChange={(e) => setRfqId(e.target.value)}>
                {rfqs.data!.data.map((r) => <option key={r.id} value={r.id}>{r.doc_no} · {humanize(r.status)}</option>)}
              </select>
            )}
            {can(me.data, 'indent', 'create') && <Button onClick={() => setNewIndent(true)}>New indent</Button>}
            {can(me.data, 'purchase_order', 'create') && <Button onClick={() => router.push('/purchase/orders/new')}>New PO</Button>}
            {can(me.data, 'vendor_bill', 'create') && <Button onClick={() => router.push('/purchase/bills/new')}>Enter vendor bill</Button>}
            {can(me.data, 'payment', 'create') && <Button onClick={() => router.push('/purchase/payments/new')}>Pay vendor</Button>}
            <Button onClick={() => setNewRfq(true)}>New RFQ</Button>
            {rfq?.status === 'open' && <Button onClick={() => setQuote(true)}>Enter quote</Button>}
            <Button variant="primary" disabled={!best || rfq?.status !== 'open' || !plantId || award.isPending} onClick={() => best && award.mutate(best.vendor_id)}>
              Award · create PO
            </Button>
          </>
        }
      />
      {!rfq ? (
        <Card>
          <EmptyState title={rfqs.isLoading ? 'Loading…' : 'No RFQs yet'}>Send a request for quotation to compare vendors on landed cost, lead time, on-time delivery and quality.</EmptyState>
        </Card>
      ) : line && line.quotes.length ? (
        <>
          <Row>
            {line.quotes.slice(0, 3).map((q) => <VendorCard key={q.vendor_id} q={q} recommended={q.vendor_id === line.recommended_vendor_id} uom={uom} />)}
          </Row>
          <div className="note pb">
            <b>Why {best?.vendor}:</b> {line.reason.replace(/^Recommend [^:]+:\s*/, '')}
            {line.missing.length ? ` Still waiting for: ${line.missing.join(', ')}.` : ''}
          </div>
        </>
      ) : (
        <Card>
          <EmptyState title="No quotes yet">{`Waiting for ${line?.missing.join(', ') || 'vendors'}. Use “Enter quote” when a vendor replies.`}</EmptyState>
        </Card>
      )}
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle action="All open POs" onAction={() => setTab('orders')}>Open purchase orders</CardTitle>
          <Table rowKey={(p) => p.id} rows={openPos} onRowClick={(p) => router.push(`/purchase/orders/${p.id}`)} empty={<EmptyState title="No open POs" />} columns={[
            { key: 'n', header: 'PO', render: (p) => <b>{p.doc_no}</b> },
            { key: 'v', header: 'Vendor', render: (p) => p.vendor_name ?? '—' },
            { key: 'a', header: 'Value', num: true, render: (p) => formatMoney(p.total_paise, { compact: true }) },
            { key: 'd', header: 'Due', render: (p) => formatDayMonth(p.committed_date ?? p.doc_date) },
            { key: 's', header: 'Status', render: (p) => (p.committed_date ? <Pill tone="g">Date confirmed</Pill> : p.acknowledged_at ? <Pill tone="c">Acknowledged</Pill> : <StatusPill status={p.status} />) },
          ]} />
        </Card>
        <Card flex={2}>
          <CardTitle action={String(openIndents.length)}>Indents to act on</CardTitle>
          {openIndents.length === 0 && <EmptyState title="No open indents" />}
          {openIndents.slice(0, 4).map((i) => (
            <ListItem key={i.id} onClick={() => router.push(`/purchase/indents/${i.id}`)} title={i.doc_no} subtitle={`${humanize(i.origin)} · ${formatMoney(i.value_paise, { compact: true })}`} right={<Pill tone={i.status === 'pending_approval' ? 'b' : i.origin === 'rate_contract' ? 'g' : 'a'}>{i.status === 'pending_approval' ? 'Approve' : humanize(i.status)}</Pill>} />
          ))}
          <div className="ct" style={{ marginTop: 14 }}>Payment proposal — next 15 days</div>
          {(proposal.data ?? []).length === 0 && <EmptyState title="Nothing due" />}
          {(proposal.data ?? []).map((p) => (
            <ListItem key={p.bill_id} onClick={() => router.push(`/purchase/bills/${p.bill_id}`)} title={p.vendor} subtitle={`${p.doc_no} · due ${formatDayMonth(p.due_date)}`} right={<span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{p.msme && <Pill tone="b">MSME</Pill>}<b>{formatMoney(p.open_paise, { compact: true })}</b></span>} />
          ))}
        </Card>
      </Row>
      <Tabs<Tab> tabs={[{ key: 'orders', label: 'Purchase orders' }, { key: 'indents', label: 'Indents' }, { key: 'rfqs', label: 'RFQs' }, { key: 'bills', label: 'Vendor bills' }]} value={tab} onChange={setTab} />
      <Row>
        {tab === 'orders' && <ListCard<Po> title="Purchase orders" path="/purchase/orders" exportName="purchase-orders" defaultSort="-doc_date" columns={poCols} searchPlaceholder="Search PO no." onRowClick={(r) => router.push(`/purchase/orders/${r.id}`)} />}
        {tab === 'indents' && <ListCard<Indent> title="Indents" path="/purchase/indents" exportName="indents" defaultSort="-doc_date" columns={indCols} searchPlaceholder="Search indent no." onRowClick={(r) => router.push(`/purchase/indents/${r.id}`)} />}
        {tab === 'rfqs' && <ListCard<Rfq> title="Requests for quotation" path="/purchase/rfqs" exportName="rfqs" defaultSort="-created_at" columns={rfqCols} searchPlaceholder="Search RFQ no." onRowClick={(r) => { setRfqId(r.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }} selectedKey={rfq?.id} />}
        {tab === 'bills' && <ListCard<Bill> title="Vendor bills" path="/purchase/bills" exportName="vendor-bills" defaultSort="due_date" columns={billCols} searchPlaceholder="Search bill or invoice no." onRowClick={(r) => router.push(r.kind === 'debit_note' ? `/notes/debit/${r.id}` : `/purchase/bills/${r.id}`)} />}
      </Row>
      <NewIndent open={newIndent} onClose={() => setNewIndent(false)} />
      <NewRfq open={newRfq} onClose={() => setNewRfq(false)} onCreated={setRfqId} indents={openIndents} />
      {rfq && <EnterQuote rfq={rfq} open={quote} onClose={() => setQuote(false)} />}
    </>
  );
}
