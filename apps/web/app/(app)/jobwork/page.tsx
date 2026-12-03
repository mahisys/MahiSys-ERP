'use client';
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, EmptyState, FieldBox, KpiCard, ListItem, PageHeader, Pill, ProgressBar, Row, StatusPill, Table, daysBetween, formatDayMonth, formatMoney, formatQty, humanize, useToast, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { downloadCsv, type Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe, addDaysStr } from '@/lib/hooks';
import type { DocRow, Task } from '@/lib/types';
import { JobworkBill, NewChallan, RecordReceipt, pendingQty } from './forms';

interface Challan extends DocRow { vendor_id: string; process: string; expected_return: string | null; goods_kind: 'inputs' | 'capital_goods'; rate_per_unit_paise: string; eway_bill_no: string | null; lines?: { id: string; item_id: string; qty_sent: string; qty_received: string; process_loss: string; scrap_returned: string; value_paise: string }[] }
interface AtVendor { challan: string; vendor: string; process: string; item_id: string; qty_at_vendor: number; value_paise: string; days_out: number; expected_return: string | null }

const OPEN = ['draft', 'sent', 'partially_received'];
// ASSUMPTION: statutory return limit shown on screen = 365 days for inputs, 1095 for capital goods (settings hold the real values).
const limit = (c: Challan) => (c.goods_kind === 'capital_goods' ? 1095 : 365);

function challanStatus(c: Challan, today: string): { label: string; tone: 'g' | 'r' | 'a' | 'b' | 'n' | 'c' } {
  if (!OPEN.includes(c.status)) return { label: humanize(c.status), tone: c.status === 'closed' ? 'g' : 'n' };
  const out = daysBetween(c.doc_date, today);
  if (out > limit(c) * 0.5) return { label: 'GST limit watch', tone: 'r' };
  if (c.expected_return && c.expected_return.slice(0, 10) < today) return { label: 'Overdue · reminded', tone: 'r' };
  if (c.status === 'partially_received') return { label: 'Part received', tone: 'a' };
  if (c.expected_return && c.expected_return.slice(0, 10) <= addDaysStr(today, 3)) return { label: `Due ${formatDayMonth(c.expected_return)}`, tone: 'g' };
  return { label: c.status === 'draft' ? 'Draft' : 'On time', tone: c.status === 'draft' ? 'b' : 'g' };
}

export default function JobWorkPage() {
  const params = useSearchParams();
  const toast = useToast();
  const today = istToday();
  const [sel, setSel] = useState<string | null>(params.get('challan'));
  const [modal, setModal] = useState<'new' | 'receipt' | 'bill' | null>(null);
  const me = useMe();
  const vendors = useLookup('vendor');
  const items = useLookup('item');
  const all = useApi<Paged<Challan>>('/jobwork/challans', { pageSize: 500, sort: 'doc_date' });
  const atVendor = useApi<AtVendor[]>('/jobwork/at-vendor');
  const detail = useApi<Challan>(sel ? `/jobwork/challans/${sel}` : null);
  const trail = useApi<Paged<Task>>(sel ? '/tasks' : null, { pageSize: 20, sort: 'created_at', filter: JSON.stringify({ entity_type: 'jobwork_challan', entity_id: sel }) });
  const send = useAction<string>((id) => `/jobwork/challans/${id}/send`, { body: () => ({}), invalidate: ['/jobwork'], success: 'Challan sent. Vendor reminders and the GST return clock have started.' });
  const close = useAction<string>((id) => `/jobwork/challans/${id}/close`, { body: () => ({}), invalidate: ['/jobwork'], success: 'Challan closed.' });

  const k = useMemo(() => {
    const open = (all.data?.data ?? []).filter((c) => OPEN.includes(c.status));
    const overdue = open.filter((c) => c.expected_return && c.expected_return.slice(0, 10) < today);
    const oldest = open.reduce((m, c) => Math.max(m, daysBetween(c.doc_date, today)), 0);
    const av = atVendor.data ?? [];
    return { open, overdue, oldest, value: av.reduce((s, a) => s + BigInt(a.value_paise), 0n), vendors: new Set(av.map((a) => a.vendor)).size, dueWeek: open.filter((c) => c.expected_return && c.expected_return.slice(0, 10) <= addDaysStr(today, 7)).length };
  }, [all.data, atVendor.data, today]);

  const onLoaded = useCallback((rows: Challan[]) => setSel((s) => s ?? rows[0]?.id ?? null), []);
  const cols: Column<Challan>[] = [
    { key: 'n', header: 'Challan', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'v', header: 'Vendor · process', sort: 'vendor_id', render: (r) => `${r.vendor_name ?? '—'} · ${r.process.toLowerCase()}` },
    { key: 'd', header: 'Sent', sort: 'doc_date', render: (r) => formatDayMonth(r.doc_date) },
    { key: 'e', header: 'Due back', sort: 'expected_return', render: (r) => formatDayMonth(r.expected_return) },
    {
      key: 'out',
      header: 'Days out (of limit)',
      render: (r) => {
        const out = OPEN.includes(r.status) ? daysBetween(r.doc_date, today) : 0;
        const pct = (out / limit(r)) * 100;
        return (
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 60 }}><ProgressBar percent={pct} tone={pct > 50 ? 'red' : pct > 8 ? 'amber' : 'default'} label="Days out of statutory limit" /></span>
            <span style={{ width: 36, textAlign: 'right' }}>{out}</span>
          </span>
        );
      },
    },
    { key: 's', header: 'Status', sort: 'status', render: (r) => { const s = challanStatus(r, today); return <Pill tone={s.tone}>{s.label}</Pill>; } },
  ];

  const c = detail.data;
  return (
    <>
      <PageHeader
        title="Material at vendors"
        sub={`Outward job work · ${k.open.length} open challans across ${new Set(k.open.map((c) => c.vendor_id)).size} vendors · GST return limit: 1 year for inputs`}
        actions={
          <>
            <Button onClick={() => downloadCsv('/jobwork/challans', { sort: 'doc_date' }, 'itc04-challans').catch((e: Error) => toast(e.message, 'bad'))}>ITC-04 data</Button>
            {can(me.data, 'jobwork_challan', 'create') && <Button variant="primary" onClick={() => setModal('new')}>+ New challan</Button>}
          </>
        }
      />
      <Row>
        <KpiCard label="Value lying outside" value={formatMoney(k.value, { compact: true })} tone="b" note={`${k.vendors} vendors`} />
        <KpiCard label="Open challans" value={k.open.length} tone="b" note={`Due this week: ${k.dueWeek}`} />
        <KpiCard label="Overdue" value={k.overdue.length} tone={k.overdue.length ? 'r' : 'g'} note={k.overdue.length ? 'Reminders go out automatically' : 'Nothing overdue'} />
        <KpiCard label="Oldest challan" value={`${k.oldest} days`} tone="a" note="GST limit watch" />
      </Row>
      <Row style={{ flex: 1 }}>
        <ListCard<Challan> title="Challans" path="/jobwork/challans" exportName="jobwork-challans" defaultSort="doc_date" columns={cols} searchPlaceholder="Search challan or process" onRowClick={(r) => setSel(r.id)} selectedKey={sel} onLoaded={onLoaded} />
        <Card flex={2}>
          {!c ? (
            <EmptyState title={sel ? 'Loading…' : 'Pick a challan'} />
          ) : (
            <>
              <CardTitle>{`${c.doc_no} · ${vendors.name(c.vendor_id)}`}</CardTitle>
              <FieldBox label="Sent">{`${formatDayMonth(c.doc_date)} · ${(c.lines ?? []).map((l) => `${formatQty(l.qty_sent, String(items.map.get(l.item_id)?.uom ?? ''))} ${items.name(l.item_id).toLowerCase()}`).join(', ')} for ${c.process.toLowerCase()}`}</FieldBox>
              <FieldBox label="Due back" valueClass={c.expected_return && c.expected_return.slice(0, 10) < today && OPEN.includes(c.status) ? 'r' : undefined}>
                {c.expected_return ? `${formatDayMonth(c.expected_return)}${OPEN.includes(c.status) && c.expected_return.slice(0, 10) < today ? ` · ${daysBetween(c.expected_return, today)} days overdue` : ''}` : '—'}
              </FieldBox>
              <Table rowKey={(l) => l.id} rows={c.lines ?? []} columns={[
                { key: 'i', header: 'Item', render: (l) => items.name(l.item_id) },
                { key: 's', header: 'Sent', num: true, render: (l) => formatQty(l.qty_sent) },
                { key: 'r', header: 'Back', num: true, render: (l) => formatQty(l.qty_received) },
                { key: 'p', header: 'Loss', num: true, render: (l) => formatQty(n2(l.process_loss) + n2(l.scrap_returned)) },
              ]} />
              <div className="ct" style={{ marginTop: 14 }}>Follow-up trail</div>
              {(trail.data?.data ?? []).length === 0 && <EmptyState title="No follow-ups yet" />}
              {(trail.data?.data ?? []).map((t) => (
                <ListItem key={t.id} title={t.title} subtitle={`${formatDayMonth(t.created_at)} · ${humanize(t.owner_role)}`} right={t.escalation_level > 0 ? <Pill tone="a">{`L${t.escalation_level}`}</Pill> : <StatusPill status={t.status} />} />
              ))}
              <div className="btns" style={{ marginTop: 12 }}>
                {c.status === 'draft' && <Button variant="primary" disabled={send.isPending} onClick={() => send.mutate(c.id)}>Send challan</Button>}
                {['sent', 'partially_received'].includes(c.status) && (c.lines ?? []).some((l) => pendingQty(l) > 0) && <Button variant="primary" onClick={() => setModal('receipt')}>Record material back</Button>}
                {c.status !== 'draft' && (c.lines ?? []).some((l) => n2(l.qty_received) > 0) && can(me.data, 'vendor_bill', 'create') && <Button onClick={() => setModal('bill')}>Book job-work bill</Button>}
                {['sent', 'partially_received', 'received'].includes(c.status) && <Button disabled={close.isPending} onClick={() => close.mutate(c.id)}>Close challan</Button>}
              </div>
            </>
          )}
        </Card>
      </Row>
      {modal === 'new' && <NewChallan open onClose={() => setModal(null)} onCreated={setSel} />}
      {modal === 'receipt' && c && <RecordReceipt challan={c} onClose={() => setModal(null)} />}
      {modal === 'bill' && c && <JobworkBill challan={c} onClose={() => setModal(null)} />}
    </>
  );
}

const n2 = (v: string) => Number(v) || 0;
