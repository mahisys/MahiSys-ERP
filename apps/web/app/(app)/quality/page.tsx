'use client';
import { useCallback, useMemo, useState } from 'react';
import { Button, Card, CardTitle, DarkPanel, AttentionItem, EmptyState, KpiCard, Modal, PageHeader, Pill, Row, StatusPill, Table, Tabs, formatDate, formatDayMonth, formatMoney, formatQty, humanize, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, can, useMe } from '@/lib/hooks';
import type { DocRow, WorkOrder } from '@/lib/types';
import { ComplaintModal, ContainModal, InstrumentsCard } from './forms';

interface Capa extends DocRow { ncr_id: string | null; complaint_id: string | null; root_cause: string; action: string; due_date: string | null; effectiveness_due?: string | null }
interface Complaint extends DocRow { customer_id: string; description: string; item_id: string | null }

function CapaModal({ ncr, onClose }: { ncr: { id: string; doc_no: string; defect: string; kind?: 'ncr' | 'complaint' } | null; onClose: () => void }) {
  const [f, setF] = useState({ root_cause: '', action: '', due_date: '' });
  const save = useAction<void>(() => '/quality/capas', { body: () => ({ ...(ncr!.kind === 'complaint' ? { complaint_id: ncr!.id } : { ncr_id: ncr!.id }), ...f }), invalidate: ['/quality'], success: 'CAPA opened. The owner has a task with the due date.' });
  if (!ncr) return null;
  return (
    <Modal open title={`Open CAPA · ${ncr.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={f.root_cause.length < 3 || f.action.length < 3 || !f.due_date || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Open CAPA</Button>}>
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{ncr.defect}</div>
      <Field label="Root cause" id="c-rc"><input id="c-rc" className="inp" value={f.root_cause} onChange={(e) => setF({ ...f, root_cause: e.target.value })} /></Field>
      <Field label="Corrective action" id="c-ac"><input id="c-ac" className="inp" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} /></Field>
      <Field label="Root-cause / action due date" id="c-dd"><input id="c-dd" className="inp" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
    </Modal>
  );
}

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
  const [tab, setTab] = useState<'queue' | 'ncrs' | 'capa' | 'instruments'>('queue');
  const [capaFor, setCapaFor] = useState<{ id: string; doc_no: string; defect: string; kind?: 'ncr' | 'complaint' } | null>(null);
  const [newComplaint, setNewComplaint] = useState(false);
  const [containFor, setContainFor] = useState<Complaint | null>(null);
  const canCapa = can(me.data, 'ncr', 'approve');
  const [sel, setSel] = useState<string | null>(null);
  const [inspect, setInspect] = useState<QueueRow | null>(null);
  const items = useLookup('item');
  const vendors = useLookup('vendor');
  const queue = useApi<Queue>('/quality/queue');
  const ncrs = useApi<Paged<Ncr>>('/quality/ncrs', { pageSize: 500, sort: '-doc_date' });
  const wos = useApi<Paged<WorkOrder>>('/production/work-orders', { pageSize: 500, sort: '-doc_date' });
  const capaDone = useAction<string>((id) => `/quality/capas/${id}/done`, { body: () => ({}), invalidate: ['/quality'], success: 'Action marked done. Effectiveness check is scheduled.' });
  const capaVerify = useAction<{ id: string; effective: boolean }>((b) => `/quality/capas/${b.id}/verify`, { body: (b) => ({ effective: b.effective, note: b.effective ? 'Verified effective' : 'Not effective; reopen' }), invalidate: ['/quality'], success: 'Effectiveness recorded.' });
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
      <PageHeader title="Quality" sub="Inspection queue by priority · NCRs with disposition · lots stay blocked until released" actions={can(me.data, 'complaint', 'create') ? <Button variant="primary" onClick={() => setNewComplaint(true)}>+ Customer complaint</Button> : undefined} />
      <Row>
        <KpiCard label="Waiting for inspection" value={rows.length} tone="a" note={`${rows.filter((r) => r.stage === 'Incoming').length} incoming · ${rows.filter((r) => r.stage === 'Final').length} final`} />
        <KpiCard label="Open NCRs" value={k.open.length} tone={k.open.length ? 'r' : 'g'} note={k.open.length ? 'Disposition due from quality head' : 'None open'} />
        <KpiCard label="Cost if scrapped" value={formatMoney(k.cost, { compact: true })} tone="r" note="Open NCRs" />
        <KpiCard label="First-pass yield" value={k.fpy === null ? '—' : `${k.fpy}%`} tone="g" note="Across work orders" />
      </Row>
      <Tabs tabs={[{ key: 'queue', label: 'Inspection queue' }, { key: 'ncrs', label: 'NCRs' }, { key: 'capa', label: 'Complaints and CAPA' }, { key: 'instruments', label: 'Instruments' }]} value={tab} onChange={setTab} />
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
        ) : tab === 'capa' ? (
          <div className="f3" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <ListCard<Capa>
              title="CAPA"
              path="/quality/capas"
              exportName="capas"
              defaultSort="-created_at"
              searchPlaceholder="Search CAPA, cause or action"
              columns={[
                { key: 'n', header: 'CAPA', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
                { key: 'rc', header: 'Root cause', render: (r) => r.root_cause },
                { key: 'a', header: 'Action', render: (r) => r.action },
                { key: 'd', header: 'Due', sort: 'due_date', render: (r) => formatDayMonth(r.due_date) },
                { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
                { key: 'x', header: '', render: (r) => (!canCapa ? null : r.status === 'open' ? <Button small onClick={() => capaDone.mutate(r.id)}>Action done</Button> : r.status === 'verification' ? <span style={{ display: 'flex', gap: 6 }}><Button small variant="primary" onClick={() => capaVerify.mutate({ id: r.id, effective: true })}>Effective</Button><Button small onClick={() => capaVerify.mutate({ id: r.id, effective: false })}>Not effective</Button></span> : null) },
              ]}
            />
            <ListCard<Complaint>
              title="Customer complaints"
              path="/quality/complaints"
              exportName="complaints"
              defaultSort="-doc_date"
              searchPlaceholder="Search complaint"
              columns={[
                { key: 'n', header: 'Complaint', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
                { key: 'c', header: 'Customer', sort: 'customer_id', render: (r) => r.customer_name ?? '—' },
                { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
                { key: 'x', header: 'Description', render: (r) => r.description },
                { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
                {
                  key: 'a',
                  header: '',
                  render: (r) => (
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {r.status === 'open' && can(me.data, 'complaint', 'approve') && <Button small variant="primary" onClick={() => setContainFor(r)}>Contain</Button>}
                      {['open', 'contained'].includes(r.status) && canCapa && <Button small onClick={() => setCapaFor({ id: r.id, doc_no: r.doc_no, defect: r.description, kind: 'complaint' })}>Open CAPA</Button>}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        ) : tab === 'instruments' ? (
          <InstrumentsCard />
        ) : (
          <ListCard<Ncr> title="Non-conformance reports" path="/quality/ncrs" exportName="ncrs" defaultSort="-doc_date" columns={ncrCols} searchPlaceholder="Search NCR or defect" onRowClick={(r) => setSel(r.id)} selectedKey={sel} onLoaded={onLoaded} />
        )}
        {tab !== 'instruments' && <DarkPanel tag={ncr ? `${ncr.doc_no} ${ncr.disposition ? 'CLOSED' : 'OPENED'}` : 'NCR'} title={ncr ? ncr.defect : 'No NCR selected'} flex={2}>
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
              {can(me.data, 'ncr', 'approve') && (
                <AttentionItem>
                  Repeat defect or systemic cause? <button className="link" style={{ color: '#3DE2E5' }} onClick={() => setCapaFor(ncr)}>Open CAPA with root-cause date →</button>
                </AttentionItem>
              )}
            </>
          ) : (
            <AttentionItem>{tab === 'queue' ? 'Open the NCRs tab to review and dispose of rejected lots.' : 'Pick an NCR from the list.'}</AttentionItem>
          )}
          {tab === 'queue' && k.open.length > 0 && !ncr && <Button onClick={() => setTab('ncrs')}>Review NCRs</Button>}
        </DarkPanel>}
      </Row>
      <InspectModal row={inspect} onClose={() => setInspect(null)} />
      <CapaModal key={capaFor?.id ?? 'none'} ncr={capaFor} onClose={() => setCapaFor(null)} />
      <ComplaintModal open={newComplaint} onClose={() => setNewComplaint(false)} />
      <ContainModal complaint={containFor} onClose={() => setContainFor(null)} />
    </>
  );
}
