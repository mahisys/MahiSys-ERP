'use client';
import { useCallback, useMemo, useState } from 'react';
import { Button, Card, CardTitle, DarkPanel, AttentionItem, EmptyState, KpiCard, Modal, PageHeader, Pill, Row, StatusPill, Table, Tabs, formatDate, formatDayMonth, formatMoney, formatQty, humanize, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, can, useMe } from '@/lib/hooks';
import type { DocRow, WorkOrder } from '@/lib/types';

interface Ncr extends DocRow { item_id: string; lot_id: string | null; vendor_id: string | null; qty: string; defect: string; cost_paise: string; disposition: string | null; source_type: string }
interface GrnLine { id: string; item_id: string; received_qty?: string; accepted_qty?: string; qty?: string; heat_no?: string | null; grn: { doc_no: string; doc_date: string; vendor_id: string } }
interface Queue { incoming: GrnLine[]; final: WorkOrder[] }
interface QueueRow { key: string; ref_type: 'grn_line' | 'work_order'; ref_id: string; stage: string; doc: string; item_id: string; qty: number; since: string; party: string }

const DISPOSITIONS: { key: 'rework' | 'scrap' | 'return_to_vendor' | 'use_as_is'; label: string }[] = [
  { key: 'rework', label: 'Rework' },
  { key: 'scrap', label: 'Scrap' },
  { key: 'use_as_is', label: 'Deviation' },
  { key: 'return_to_vendor', label: 'Return' },
];

function InspectModal({ row, onClose }: { row: QueueRow | null; onClose: () => void }) {
  const [acc, setAcc] = useState('');
  const [rej, setRej] = useState('0');
  const [defect, setDefect] = useState('');
  const save = useAction<void>(() => '/quality/inspections', {
    body: () => ({ ref_type: row!.ref_type, ref_id: row!.ref_id, doc_date: istToday(), accepted_qty: Number(acc), rejected_qty: Number(rej || 0), defect: defect || undefined }),
    invalidate: ['/quality', '/stores'],
    success: Number(rej) > 0 ? 'Saved. An NCR was opened for the rejected quantity.' : 'Saved. The lot is released.',
  });
  if (!row) return null;
  const valid = Number(acc) >= 0 && acc !== '' && Number(acc) + Number(rej || 0) > 0 && (Number(rej || 0) === 0 || defect.length > 2);
  return (
    <Modal open title={`Inspect ${row.doc}`} onClose={onClose} actions={<Button variant="primary" disabled={!valid || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Save inspection</Button>}>
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`${row.stage} · ${formatQty(row.qty)} to inspect`}</div>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label="Accepted" id="i-a"><input id="i-a" className="inp" inputMode="decimal" value={acc} onChange={(e) => setAcc(e.target.value)} /></Field>
        <Field label="Rejected" id="i-r"><input id="i-r" className="inp" inputMode="decimal" value={rej} onChange={(e) => setRej(e.target.value)} /></Field>
      </div>
      <Field label="Defect (needed when rejecting)" id="i-d"><input id="i-d" className="inp" value={defect} onChange={(e) => setDefect(e.target.value)} placeholder="For example: thickness out by 0.03 mm" /></Field>
    </Modal>
  );
}

export default function QualityPage() {
  const me = useMe();
  const [tab, setTab] = useState<'queue' | 'ncrs'>('queue');
  const [sel, setSel] = useState<string | null>(null);
  const [inspect, setInspect] = useState<QueueRow | null>(null);
  const items = useLookup('item');
  const vendors = useLookup('vendor');
  const queue = useApi<Queue>('/quality/queue');
  const ncrs = useApi<Paged<Ncr>>('/quality/ncrs', { pageSize: 500, sort: '-doc_date' });
  const wos = useApi<Paged<WorkOrder>>('/production/work-orders', { pageSize: 500, sort: '-doc_date' });
  const dispose = useAction<{ id: string; disposition: string }>((b) => `/quality/ncrs/${b.id}/disposition`, { body: (b) => ({ disposition: b.disposition }), invalidate: ['/quality', '/stores', '/home'], success: 'Disposition recorded. Follow-up tasks were created.' });

  const rows: QueueRow[] = useMemo(() => [
    ...(queue.data?.incoming ?? []).map((l) => ({ key: l.id, ref_type: 'grn_line' as const, ref_id: l.id, stage: 'Incoming', doc: l.grn.doc_no, item_id: l.item_id, qty: Number(l.accepted_qty ?? l.received_qty ?? l.qty ?? 0), since: l.grn.doc_date, party: vendors.name(l.grn.vendor_id) })),
    ...(queue.data?.final ?? []).map((w) => ({ key: w.id, ref_type: 'work_order' as const, ref_id: w.id, stage: 'Final', doc: w.doc_no, item_id: w.item_id, qty: Number(w.good_qty), since: w.planned_end ?? w.doc_date, party: 'Production' })),
  ], [queue.data, vendors]);

  const k = useMemo(() => {
    const all = ncrs.data?.data ?? [];
    const open = all.filter((n) => !n.disposition);
    const w = wos.data?.data ?? [];
    const good = w.reduce((s, x) => s + Number(x.good_qty), 0);
    const rej = w.reduce((s, x) => s + Number(x.rejected_qty), 0);
    return { open, cost: open.reduce((s, n) => s + BigInt(n.cost_paise), 0n), fpy: good + rej ? Math.round((good / (good + rej)) * 1000) / 10 : null };
  }, [ncrs.data, wos.data]);

  const onLoaded = useCallback((r: Ncr[]) => setSel((s) => s ?? r.find((x) => !x.disposition)?.id ?? r[0]?.id ?? null), []);
  const ncr = (ncrs.data?.data ?? []).find((n) => n.id === sel) ?? k.open[0];
  const ncrCols: Column<Ncr>[] = [
    { key: 'n', header: 'NCR', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'i', header: 'Item', render: (r) => r.item_name ?? '—' },
    { key: 'd', header: 'Defect', render: (r) => r.defect },
    { key: 'q', header: 'Qty', num: true, render: (r) => formatQty(r.qty) },
    { key: 'c', header: 'Cost ₹', num: true, render: (r) => formatMoney(r.cost_paise, { plain: true }) },
    { key: 's', header: 'Disposition', sort: 'disposition', render: (r) => (r.disposition ? <Pill tone="g">{humanize(r.disposition)}</Pill> : <Pill tone="a">Waiting</Pill>) },
  ];

  return (
    <>
      <PageHeader title="Quality" sub="Inspection queue by priority · NCRs with disposition · lots stay blocked until released" />
      <Row>
        <KpiCard label="Waiting for inspection" value={rows.length} tone="a" note={`${rows.filter((r) => r.stage === 'Incoming').length} incoming · ${rows.filter((r) => r.stage === 'Final').length} final`} />
        <KpiCard label="Open NCRs" value={k.open.length} tone={k.open.length ? 'r' : 'g'} note={k.open.length ? 'Disposition due from quality head' : 'None open'} />
        <KpiCard label="Cost if scrapped" value={formatMoney(k.cost, { compact: true })} tone="r" note="Open NCRs" />
        <KpiCard label="First-pass yield" value={k.fpy === null ? '—' : `${k.fpy}%`} tone="g" note="Across work orders" />
      </Row>
      <Tabs tabs={[{ key: 'queue', label: 'Inspection queue' }, { key: 'ncrs', label: 'NCRs' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'queue' ? (
          <Card flex={3}>
            <CardTitle>Inspection queue</CardTitle>
            <Table
              rowKey={(r) => r.key}
              rows={rows}
              empty={<EmptyState title={queue.isLoading ? 'Loading…' : 'Nothing waiting for inspection'} />}
              columns={[
                { key: 's', header: 'Stage', render: (r) => <Pill tone={r.stage === 'Incoming' ? 'b' : 'c'}>{r.stage}</Pill> },
                { key: 'd', header: 'Document', render: (r) => <b>{r.doc}</b> },
                { key: 'i', header: 'Item', render: (r) => items.name(r.item_id) },
                { key: 'p', header: 'From', render: (r) => r.party },
                { key: 'q', header: 'Qty', num: true, render: (r) => formatQty(r.qty, String(items.map.get(r.item_id)?.uom ?? '')) },
                { key: 'w', header: 'Since', render: (r) => formatDate(r.since) },
                { key: 'a', header: '', render: (r) => (can(me.data, 'inspection', 'create') ? <Button small variant="primary" onClick={() => setInspect(r)}>Inspect</Button> : <Pill tone="a">On hold</Pill>) },
              ]}
            />
          </Card>
        ) : (
          <ListCard<Ncr> title="Non-conformance reports" path="/quality/ncrs" exportName="ncrs" defaultSort="-doc_date" columns={ncrCols} searchPlaceholder="Search NCR or defect" onRowClick={(r) => setSel(r.id)} selectedKey={sel} onLoaded={onLoaded} />
        )}
        <DarkPanel tag={ncr ? `${ncr.doc_no} ${ncr.disposition ? 'CLOSED' : 'OPENED'}` : 'NCR'} title={ncr ? ncr.defect : 'No NCR selected'} flex={2}>
          {ncr ? (
            <>
              <AttentionItem>{`${ncr.item_name ?? items.name(ncr.item_id)} · ${formatQty(ncr.qty)} on hold. Estimated cost if scrapped: ${formatMoney(ncr.cost_paise)}.`}</AttentionItem>
              <AttentionItem>{`Raised ${formatDayMonth(ncr.doc_date)} from ${humanize(ncr.source_type).toLowerCase()}${ncr.vendor_id ? ` · vendor ${ncr.vendor_name ?? vendors.name(ncr.vendor_id)}` : ''}.`}</AttentionItem>
              {ncr.disposition ? (
                <AttentionItem>{`Disposition: ${humanize(ncr.disposition)}.`}</AttentionItem>
              ) : (
                <>
                  <AttentionItem>Disposition is due from the quality head. It escalates to the plant head when overdue.</AttentionItem>
                  <div style={{ display: 'flex', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                    {DISPOSITIONS.filter((d) => d.key !== 'return_to_vendor' || ncr.vendor_id).map((d) => (
                      <Button key={d.key} disabled={dispose.isPending || !can(me.data, 'ncr', 'approve')} onClick={() => dispose.mutate({ id: ncr.id, disposition: d.key })}>
                        {d.label}
                      </Button>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            <AttentionItem>{tab === 'queue' ? 'Open the NCRs tab to review and dispose of rejected lots.' : 'Pick an NCR from the list.'}</AttentionItem>
          )}
          {tab === 'queue' && k.open.length > 0 && !ncr && <Button onClick={() => setTab('ncrs')}>Review NCRs</Button>}
        </DarkPanel>
      </Row>
      <InspectModal row={inspect} onClose={() => setInspect(null)} />
    </>
  );
}
