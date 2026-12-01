'use client';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, ListItem, Pill, Row, StatusPill, Table, Tabs, daysBetween, formatDate, formatDayMonth, formatMoney, formatQty, humanize } from '@mahisys/ui';
import type { Paged } from '@/lib/api';
import { useAction, useApi, useLookup } from '@/lib/hooks';
import type { CostSheet, Quotation } from '@/lib/types';

type Tab = 'cost' | 'terms' | 'revisions' | 'history';

const COMPONENT_LABEL: Record<string, string> = { material: 'Material', machine: 'Machining', labour: 'Labour', job_work: 'Job work', tooling: 'Tooling', packing: 'Packing', freight: 'Freight', overhead: 'Overheads' };

function basis(cs: CostSheet, component: string): string {
  const i = cs.input;
  if (component === 'material') return (i.materials ?? []).map((m) => `${m.itemCode} × ${m.qtyPerUnit}${m.scrapPercent ? ` (+${m.scrapPercent}% scrap)` : ''}`).join(', ') || '—';
  if (component === 'machine' || component === 'labour') return (i.operations ?? []).map((o) => `${o.code} ${o.cycleMinutes} min`).join(', ') || '—';
  if (component === 'overhead') return i.overheadPercent !== undefined ? `${i.overheadPercent}% on cost` : '—';
  return '—';
}

function CostSheetCard({ cs, q }: { cs: CostSheet; q: Quotation }) {
  const r = cs.result;
  const rows = r.lines.filter((l) => BigInt(l.totalPaise) !== 0n);
  const margin = r.marginPaise !== undefined ? Number(cs.input.marginPercent ?? 0) : null;
  const line = q.lines.find((l) => l.cost_sheet_id === cs.id);
  return (
    <Card flex={3}>
      <CardTitle action={`Version ${cs.version} · for ${formatQty(cs.quantity)} pcs`}>Cost sheet — per piece</CardTitle>
      <Table
        rowKey={(x) => x.component}
        rows={[...rows.map((l) => ({ component: l.component, per: l.perUnitPaise })), ...(r.unitMarginPaise ? [{ component: 'margin', per: r.unitMarginPaise as string }] : [])]}
        columns={[
          { key: 'el', header: 'Element', render: (x) => <b>{COMPONENT_LABEL[x.component] ?? humanize(x.component)}</b> },
          { key: 'basis', header: 'Basis', render: (x) => (x.component === 'margin' ? `${margin ?? '—'}%` : basis(cs, x.component)) },
          { key: 'src', header: 'Source', render: (x) => (x.component === 'margin' ? (cs.input.marginFloorPercent !== undefined ? `Floor is ${cs.input.marginFloorPercent}%` : '—') : x.component === 'material' ? 'Last purchase rate' : x.component === 'machine' || x.component === 'labour' ? 'Routing' : 'Costing policy') },
          { key: 'per', header: '₹ per piece', num: true, render: (x) => formatMoney(x.per, { plain: true }) },
        ]}
        footer={
          <tr>
            <td><b style={{ fontSize: 16 }}>Quote price</b></td>
            <td>Valid until {formatDate(q.valid_until)}</td>
            <td />
            <td className="n"><b style={{ fontSize: 16 }}>{formatMoney(line?.rate_paise ?? (r.unitPricePaise as string))}</b></td>
          </tr>
        }
      />
      <div style={{ marginTop: 14, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <FieldBox label="Order value" style={{ flex: 1, margin: 0 }}>{formatMoney(q.total_paise)} + GST</FieldBox>
        <FieldBox label="Payment terms" style={{ flex: 1, margin: 0 }}>{q.payment_terms ?? '—'}</FieldBox>
        <FieldBox label="Cost per piece" style={{ flex: 1, margin: 0 }}>{formatMoney(r.unitCostPaise as string)}</FieldBox>
      </div>
    </Card>
  );
}

export default function QuotationPage() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<Tab>('cost');
  const q = useApi<Quotation>(`/sales/quotations/${id}`);
  const customers = useLookup('customer');
  const items = useLookup('item');
  const send = useAction<void>(() => `/sales/quotations/${id}/send`, { invalidate: ['/sales'], success: 'Quotation sent. Follow-ups are set for day 3, 7 and 14.' });
  const history = useApi<Paged<Quotation>>(q.data ? '/sales/quotations' : null, { pageSize: 20, sort: '-doc_date', filter: q.data ? JSON.stringify({ customer_id: q.data.customer_id }) : undefined });

  if (q.error) return <EmptyState title="Could not open this quotation">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const d = q.data;
  const cs = d.cost_sheets[0];
  const first = d.lines[0];
  const marginPct = cs?.result.unitPricePaise && cs.result.unitMarginPaise ? Math.round((Number(cs.result.unitMarginPaise) / Number(cs.result.unitPricePaise)) * 1000) / 10 : null;
  const floor = cs?.input.marginFloorPercent;
  const item = first ? items.map.get(first.item_id) : undefined;
  const lead = Number(item?.lead_time_days ?? 0);

  return (
    <>
      <DocHeader
        icon="QT"
        title={`Quotation ${d.doc_no} · Rev ${d.revision}`}
        sub={[customers.name(d.customer_id), `dated ${formatDate(d.doc_date)}`, item ? item.name : null, first ? formatQty(first.qty, first.uom) : null].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={d.status} />
            {marginPct !== null && <Pill tone={cs!.result.marginBelowFloor ? 'r' : 'g'}>{`Margin ${marginPct}% · ${cs!.result.marginBelowFloor ? 'below floor' : 'above floor'}`}</Pill>}
            {d.status === 'draft' && <Pill tone="a">Not sent yet</Pill>}
            {d.sent_at && <Pill tone="c">{`Sent ${formatDayMonth(d.sent_at)}`}</Pill>}
          </>
        }
        actions={
          <>
            <Button onClick={() => window.print()}>Print PDF</Button>
            <Button variant="primary" disabled={d.status !== 'draft' || send.isPending} onClick={() => send.mutate()}>
              Send to customer
            </Button>
          </>
        }
      />
      <Tabs<Tab> tabs={[{ key: 'cost', label: 'Cost sheet' }, { key: 'terms', label: 'Terms' }, { key: 'revisions', label: 'Lines' }, { key: 'history', label: 'Customer history' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'cost' && (cs ? <CostSheetCard cs={cs} q={d} /> : <Card flex={3}><EmptyState title="No cost sheet on this quotation">Cost sheets are visible to roles with costing access.</EmptyState></Card>)}
        {tab === 'terms' && (
          <Card flex={3}>
            <CardTitle>Terms</CardTitle>
            <FieldBox label="Payment terms">{d.payment_terms ?? '—'}</FieldBox>
            <FieldBox label="Valid until">{formatDate(d.valid_until)}</FieldBox>
            <FieldBox label="GST">{first ? `${first.gst_percent}% extra` : '—'}</FieldBox>
          </Card>
        )}
        {tab === 'revisions' && (
          <Card flex={3}>
            <CardTitle>Quotation lines</CardTitle>
            <Table rowKey={(l) => l.id} rows={d.lines} columns={[
              { key: 'i', header: 'Item', render: (l) => <b>{items.name(l.item_id)}</b> },
              { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty, l.uom) },
              { key: 'r', header: 'Rate ₹', num: true, render: (l) => formatMoney(l.rate_paise, { plain: true }) },
              { key: 'd', header: 'Delivery', render: (l) => formatDate(l.delivery_date) },
            ]} />
          </Card>
        )}
        {tab === 'history' && (
          <Card flex={3}>
            <CardTitle>Quotations to {customers.name(d.customer_id)}</CardTitle>
            <Table rowKey={(x) => x.id} rows={history.data?.data ?? []} columns={[
              { key: 'n', header: 'Quotation', render: (x) => <b>{x.doc_no}</b> },
              { key: 'd', header: 'Date', render: (x) => formatDate(x.doc_date) },
              { key: 'v', header: 'Value ₹', num: true, render: (x) => formatMoney(x.total_paise, { plain: true }) },
              { key: 's', header: 'Status', render: (x) => <StatusPill status={x.status} /> },
            ]} />
          </Card>
        )}
        <Card flex={2}>
          <CardTitle>Delivery promise</CardTitle>
          {first && (
            <div className="note pg" style={{ fontWeight: 600, marginBottom: 6 }}>
              ✓ {formatDate(first.delivery_date)} — {daysBetween(d.doc_date, first.delivery_date)} days from the quote date
            </div>
          )}
          <ListItem title="Material lead time" subtitle={item ? `${item.code} · item master` : undefined} right={<b>{lead} days</b>} />
          {(cs?.input.operations ?? []).map((o) => (
            <ListItem key={o.code} title={o.code} subtitle={`Setup ${o.setupMinutes} min · cycle ${o.cycleMinutes} min`} right={<b>{Math.ceil((o.setupMinutes + o.cycleMinutes * Number(first?.qty ?? 0)) / 60)} h</b>} />
          ))}
          {floor !== undefined && <ListItem title="Margin floor" subtitle="Below this the quote goes to the Owner" right={<b>{floor}%</b>} />}
        </Card>
      </Row>
    </>
  );
}
