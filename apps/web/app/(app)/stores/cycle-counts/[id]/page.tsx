'use client';
/** Cycle count: enter what is on the shelf (blind — the system figure shows after saving), then approve the difference. */
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, Pill, Row, StatusPill, Table, formatDate, formatQty, unitLabel } from '@mahisys/ui';
import { can, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { n, round4 } from '../../../purchase/shared';

interface CountLine { id: string; item_id: string; item_code?: string | null; item_name?: string | null; book_qty: string; counted_qty: string | null; lot_no?: string | null; heat_no?: string | null }
interface Count { id: string; doc_no: string; doc_date: string; warehouse_id: string; status: string; lines: CountLine[] }

export default function CycleCountPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const items = useLookup('item');
  const warehouses = useLookup('warehouse');
  const q = useApi<Count>(`/stores/cycle-counts/${id}`);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [recount, setRecount] = useState(false);
  useEffect(() => { if (q.data) setCounts(Object.fromEntries(q.data.lines.map((l) => [l.id, l.counted_qty === null ? '' : String(n(l.counted_qty))]))); }, [q.data]);
  const record = useAction<void>(() => `/stores/cycle-counts/${id}/count`, {
    body: () => ({ counts: Object.entries(counts).map(([line_id, v]) => ({ line_id, counted_qty: Number(v) })) }),
    invalidate: ['/stores/cycle-counts'],
    success: 'Count saved. The stores head can now approve any difference.',
  });
  const approve = useAction<void>(() => `/stores/cycle-counts/${id}/approve`, { invalidate: ['/stores', '/accounts'], success: 'Count approved. Stock and accounts are adjusted to the counted figures.' });

  if (q.error) return <EmptyState title="Could not open this count">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const d = q.data;
  const entering = (d.status === 'scheduled' || recount) && can(me.data, 'cycle_count', 'edit');
  const allFilled = d.lines.every((l) => (counts[l.id] ?? '').trim() !== '' && Number(counts[l.id]) >= 0 && Number.isFinite(Number(counts[l.id])));
  const diffs = d.lines.filter((l) => l.counted_qty !== null && Math.abs(n(l.counted_qty) - n(l.book_qty)) > 1e-9);
  const uom = (itemId: string) => String(items.map.get(itemId)?.uom ?? '');

  return (
    <>
      <DocHeader
        icon="CC"
        title={`Cycle count ${d.doc_no}`}
        sub={`${warehouses.name(d.warehouse_id)} · scheduled ${formatDate(d.doc_date)} · ${d.lines.length} item${d.lines.length === 1 ? '' : 's'}`}
        pills={
          <>
            <StatusPill status={d.status} label={d.status === 'scheduled' ? 'To count' : d.status === 'counted' ? 'Counted · waiting for approval' : 'Approved'} />
            {d.status !== 'scheduled' && <Pill tone={diffs.length ? 'a' : 'g'}>{diffs.length ? `${diffs.length} difference${diffs.length === 1 ? '' : 's'}` : 'No difference'}</Pill>}
          </>
        }
        actions={
          <>
            <Button onClick={() => router.push('/stores')}>Back to stores</Button>
            {d.status === 'counted' && !recount && can(me.data, 'cycle_count', 'edit') && <Button onClick={() => setRecount(true)}>Count again</Button>}
            {entering && <Button variant="primary" disabled={!allFilled || record.isPending} onClick={() => record.mutate(undefined, { onSuccess: () => setRecount(false) })}>{record.isPending ? 'Saving…' : 'Save count'}</Button>}
            {d.status === 'counted' && !recount && can(me.data, 'cycle_count', 'approve') && <Button variant="primary" disabled={approve.isPending} onClick={() => approve.mutate()}>{approve.isPending ? 'Approving…' : 'Approve and adjust stock'}</Button>}
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>{entering ? 'Enter what is on the shelf' : 'Count result'}</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={d.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <div style={{ minWidth: 150 }}><b>{l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{l.item_name}{l.lot_no ? ` · lot ${l.lot_no}${l.heat_no ? ` / heat ${l.heat_no}` : ''}` : ''}</small></div> },
              ...(entering
                ? [{
                    key: 'c', header: 'Counted', num: true,
                    render: (l: CountLine) => <input className="inp" style={{ width: 110, marginLeft: 'auto', textAlign: 'right' }} inputMode="decimal" aria-label={`Counted quantity for ${l.item_code}`} placeholder={unitLabel(uom(l.item_id) || 'unit')} value={counts[l.id] ?? ''} onChange={(e) => setCounts({ ...counts, [l.id]: e.target.value })} />,
                  }]
                : [
                    { key: 'b', header: 'System', num: true, render: (l: CountLine) => formatQty(l.book_qty, uom(l.item_id)) },
                    { key: 'c', header: 'Counted', num: true, render: (l: CountLine) => (l.counted_qty === null ? '—' : formatQty(l.counted_qty, uom(l.item_id))) },
                    { key: 'd', header: 'Difference', num: true, render: (l: CountLine) => { if (l.counted_qty === null) return '—'; const v = round4(n(l.counted_qty) - n(l.book_qty)); return v === 0 ? <Pill tone="g">None</Pill> : <Pill tone={v > 0 ? 'b' : 'r'}>{`${v > 0 ? '+' : ''}${formatQty(v, uom(l.item_id))}`}</Pill>; } },
                  ]),
            ]}
          />
          {entering && <div className="sub" style={{ marginTop: 8 }}>Count every item before looking at the system figure; it is shown once the count is saved. Enter 0 if nothing is there.</div>}
          {d.status === 'counted' && !recount && !can(me.data, 'cycle_count', 'approve') && <div className="note pb" style={{ marginTop: 10 }}>The stores head approves the difference; stock and accounts are adjusted then.</div>}
        </Card>
      </Row>
    </>
  );
}
