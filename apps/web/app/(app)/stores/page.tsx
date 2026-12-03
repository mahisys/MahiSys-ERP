'use client';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, CardTitle, EmptyState, KpiCard, ListItem, Modal, PageHeader, Pill, Row, StatusPill, Table, Tabs, formatDate, formatMoney, formatQty, formatTime, humanize, type Column } from '@mahisys/ui';
import { t } from '@mahisys/i18n';
import { ListCard, useDebounced } from '@/components/ListCard';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe, usePlantId } from '@/lib/hooks';
import type { DocRow, JobCard } from '@/lib/types';
import { IssueMaterial, NewCycleCount, TransferStock } from './StoresActions';

interface StockRow { item_id: string; item_code: string; item_name: string; uom: string; warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_kind: string; qty: number; value_paise: string }
interface Issue extends DocRow { work_order_id: string | null; work_order_no: string | null; warehouse_id: string }
interface Transfer extends DocRow { item_id: string; item_code?: string | null; item_name?: string | null; from_warehouse_id: string; to_warehouse_id: string; qty: string }
interface CycleCount extends DocRow { warehouse_id: string }
interface Grn extends DocRow { vendor_id: string; warehouse_id: string; vendor_invoice_no: string | null }
interface Gate extends DocRow { direction: 'in' | 'out'; vehicle_no: string; driver_name: string | null; party_type: string | null; party_id: string | null; against_type: string | null; party_doc_no: string | null; in_at: string; out_at: string | null }
interface Reorder { item_id: string; code?: string; name?: string; qty?: number; reorder_level?: number }
interface LotRow { item_code: string; item_name: string; uom: string; warehouse_code: string; warehouse_kind: string; lot_id: string | null; lot_no: string | null; heat_no: string | null; qc_status: string | null; age_days: number; qty: number; value_paise: string }
interface WoDetail { id: string; doc_no: string; materials: { id: string; item_id: string; required_qty: string; issued_qty: string; uom: string }[] }

// ASSUMPTION: a lot untouched for 180 days or more is shown as non-moving.
const NON_MOVING_DAYS = 180;
const LOT_PAGE = 10;

function lotStatus(r: LotRow, belowReorder: Set<string>): { label: string; tone: 'g' | 'a' | 'r' | 'c' | 'n' | 'b' } {
  if (r.qc_status === 'hold' || r.warehouse_kind === 'qc_hold') return { label: 'Awaiting inspection', tone: 'a' };
  if (r.qc_status === 'rejected' || r.warehouse_kind === 'rejected') return { label: 'Rejected', tone: 'r' };
  if (r.warehouse_kind === 'at_vendor') return { label: 'At vendor', tone: 'a' };
  if (r.warehouse_kind === 'fg') return { label: 'Ready to dispatch', tone: 'c' };
  if (r.warehouse_kind === 'wip') return { label: 'In production', tone: 'b' };
  if (belowReorder.has(r.item_code)) return { label: 'Below reorder', tone: 'r' };
  if (r.age_days >= NON_MOVING_DAYS) return { label: 'Non-moving', tone: 'n' };
  return { label: r.qc_status === 'accepted' ? 'Released' : 'Released', tone: 'g' };
}

interface Queue { incoming: { id: string; grn: { doc_no: string } }[]; final: unknown[] }

type Tab = 'lots' | 'stock' | 'grns' | 'gate' | 'issues' | 'transfers' | 'counts';

const KIND_PILL: Record<string, { label: string; tone: 'g' | 'a' | 'r' | 'c' | 'n' | 'b' }> = {
  stores: { label: 'Released', tone: 'g' },
  qc_hold: { label: 'Awaiting inspection', tone: 'a' },
  rejected: { label: 'Rejected', tone: 'r' },
  at_vendor: { label: 'At vendor', tone: 'a' },
  fg: { label: 'Ready to dispatch', tone: 'c' },
  wip: { label: 'In production', tone: 'b' },
  customer_owned: { label: 'Customer owned', tone: 'n' },
};

function GateEntry({ open, onClose }: { open: boolean; onClose: () => void }) {
  const plantId = usePlantId();
  const vendors = useLookup('vendor');
  const [f, setF] = useState({ direction: 'in', vehicle_no: '', driver_name: '', party_id: '', party_doc_no: '' });
  const save = useAction<void>(() => '/stores/gate-entries', {
    body: () => ({ plant_id: plantId, doc_date: istToday(), direction: f.direction, vehicle_no: f.vehicle_no.toUpperCase(), driver_name: f.driver_name || undefined, party_type: f.party_id ? 'vendor' : undefined, party_id: f.party_id || undefined, party_doc_no: f.party_doc_no || undefined }),
    invalidate: ['/stores'],
    success: t('gate.saved'),
  });
  return (
    <Modal open={open} title={t('gate.title')} onClose={onClose} actions={<Button variant="primary" disabled={f.vehicle_no.length < 4 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>{t('common.save')}</Button>}>
      <div className="seg" style={{ marginBottom: 12 }}>
        <button className={f.direction === 'in' ? 'on' : undefined} onClick={() => setF({ ...f, direction: 'in' })}>{t('gate.vehicleIn')}</button>
        <button className={f.direction === 'out' ? 'on' : undefined} onClick={() => setF({ ...f, direction: 'out' })}>{t('gate.vehicleOut')}</button>
      </div>
      <Field label={t('gate.vehicleNo')} id="g-v"><input id="g-v" className="inp" value={f.vehicle_no} onChange={(e) => setF({ ...f, vehicle_no: e.target.value })} placeholder="MH12AB1234" /></Field>
      <Field label={t('gate.driver')} id="g-d"><input id="g-d" className="inp" value={f.driver_name} onChange={(e) => setF({ ...f, driver_name: e.target.value })} /></Field>
      <Field label={t('gate.party')} id="g-p"><Select id="g-p" value={f.party_id} onChange={(v) => setF({ ...f, party_id: v })} options={vendors.rows.map((v) => ({ value: v.id, label: v.name }))} /></Field>
      <Field label={t('gate.partyDoc')} id="g-n"><input id="g-n" className="inp" value={f.party_doc_no} onChange={(e) => setF({ ...f, party_doc_no: e.target.value })} /></Field>
    </Modal>
  );
}

export default function StoresPage() {
  const [tab, setTab] = useState<Tab>('lots');
  const [lotPage, setLotPage] = useState(1);
  const [lq, setLq] = useState('');
  const [gate, setGate] = useState(false);
  const [issue, setIssue] = useState<{ woId?: string } | null>(null);
  const [transfer, setTransfer] = useState(false);
  const [count, setCount] = useState(false);
  const router = useRouter();
  const me = useMe();
  const [q, setQ] = useState('');
  const stock = useApi<StockRow[]>('/stores/stock');
  const reorder = useApi<Reorder[]>('/stores/reorder');
  const grns = useApi<Paged<Grn>>('/stores/grns', { pageSize: 500, sort: '-doc_date' });
  const gates = useApi<Paged<Gate>>('/stores/gate-entries', { pageSize: 20, sort: '-doc_date' });
  const lotQ = useDebounced(lq);
  const lots = useApi<{ data: LotRow[] }>('/stores/stock/lots', { page: lotPage, pageSize: LOT_PAGE, q: lotQ || undefined }, { placeholderData: (p) => p });
  const allLots = useApi<{ data: LotRow[] }>('/stores/stock/lots', { pageSize: 500 });
  const released = useApi<Paged<WoDetail & DocRow>>('/production/work-orders', { pageSize: 1, sort: 'planned_start', filter: JSON.stringify({ status: ['released', 'in_progress'] }) });
  const issueWoId = released.data?.data[0]?.id;
  const issueWo = useApi<WoDetail>(issueWoId ? `/production/work-orders/${issueWoId}` : null);
  const items = useLookup('item');
  const queue = useApi<Queue>('/quality/queue');
  const ready = useApi<JobCard[]>('/production/job-cards', { status: 'ready' });
  const vendors = useLookup('vendor');
  const warehouses = useLookup('warehouse');

  const k = useMemo(() => {
    const rows = stock.data ?? [];
    const valued = rows.filter((r) => r.warehouse_kind !== 'customer_owned');
    const nonMoving = (allLots.data?.data ?? []).filter((l) => l.age_days >= NON_MOVING_DAYS && l.warehouse_kind !== 'customer_owned').reduce((s, l) => s + BigInt(l.value_paise), 0n);
    return { value: valued.reduce((s, r) => s + BigInt(r.value_paise), 0n), items: new Set(rows.map((r) => r.item_id)).size, hold: rows.filter((r) => r.warehouse_kind === 'qc_hold').length, nonMoving };
  }, [stock.data, allLots.data]);
  const reorderCodes = new Set((reorder.data ?? []).map((r) => r.code ?? '').filter(Boolean));
  useEffect(() => setLotPage(1), [lotQ]);
  const atGate = (gates.data?.data ?? []).filter((g) => !g.out_at && g.direction === 'in');
  const filtered = (stock.data ?? []).filter((r) => !q || `${r.item_code} ${r.item_name}`.toLowerCase().includes(q.toLowerCase()));

  const grnCols: Column<Grn>[] = [
    { key: 'n', header: 'GRN', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'v', header: 'Vendor', sort: 'vendor_id', render: (r) => r.vendor_name ?? '—' },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'w', header: 'Warehouse', render: (r) => warehouses.name(r.warehouse_id) },
    { key: 'i', header: 'Vendor invoice', render: (r) => r.vendor_invoice_no ?? '—' },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];
  const issueCols: Column<Issue>[] = [
    { key: 'n', header: 'Issue', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'w', header: 'Work order', render: (r) => r.work_order_no ?? '—' },
    { key: 'f', header: 'From', render: (r) => warehouses.name(r.warehouse_id) },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];
  const transferCols: Column<Transfer>[] = [
    { key: 'n', header: 'Transfer', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'i', header: 'Item', render: (r) => r.item_name ?? items.name(r.item_id) },
    { key: 'q', header: 'Qty', num: true, render: (r) => formatQty(r.qty, String(items.map.get(r.item_id)?.uom ?? '')) },
    { key: 'f', header: 'From', render: (r) => warehouses.name(r.from_warehouse_id) },
    { key: 't', header: 'To', render: (r) => warehouses.name(r.to_warehouse_id) },
  ];
  const countCols: Column<CycleCount>[] = [
    { key: 'n', header: 'Count', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'w', header: 'Store', render: (r) => warehouses.name(r.warehouse_id) },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} label={r.status === 'scheduled' ? 'To count' : r.status === 'counted' ? 'Waiting for approval' : 'Approved'} /> },
  ];
  const gateCols: Column<Gate>[] = [
    { key: 'n', header: 'Entry', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'dir', header: 'In / out', render: (r) => <Pill tone={r.direction === 'in' ? 'b' : 'c'}>{r.direction === 'in' ? 'Inward' : 'Outward'}</Pill> },
    { key: 'v', header: 'Vehicle', sort: 'vehicle_no', render: (r) => r.vehicle_no },
    { key: 'p', header: 'Party', render: (r) => vendors.name(r.party_id) },
    { key: 'doc', header: 'Party doc', render: (r) => r.party_doc_no ?? '—' },
    { key: 't', header: 'In at', render: (r) => `${formatDate(r.in_at)} ${formatTime(r.in_at)}` },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];

  return (
    <>
      <PageHeader
        title="Stores · Today"
        sub={`${warehouses.rows.length} warehouses · ${k.items} items in stock`}
        actions={
          <>
            <Button onClick={() => setGate(true)}>Gate entry</Button>
            {can(me.data, 'grn', 'create') && <Button variant="primary" onClick={() => router.push('/stores/grns/new')}>Receive goods (GRN)</Button>}
            {can(me.data, 'material_issue', 'create') && <Button onClick={() => setIssue({})}>Issue material</Button>}
            {can(me.data, 'stock_transfer', 'create') && <Button onClick={() => setTransfer(true)}>Move stock</Button>}
            {can(me.data, 'cycle_count', 'create') && <Button onClick={() => setCount(true)}>Cycle count</Button>}
            <Button onClick={() => setTab('grns')}>GRN register</Button>
          </>
        }
      />
      <Row>
        <KpiCard label="Stock value" value={formatMoney(k.value, { compact: true })} tone="a" note={`Non-moving ${formatMoney(k.nonMoving, { compact: true })}`} />
        <KpiCard label="Lots on QC hold" value={queue.data?.incoming.length ?? 0} tone="b" note={`${atGate.length} vehicle${atGate.length === 1 ? "" : "s"} at gate`} />
        <KpiCard label="Issues pending" value={ready.data?.length ?? 0} tone="b" note="Job cards ready for material" />
        <KpiCard label="Below reorder" value={reorder.data?.length ?? 0} tone={reorder.data?.length ? 'r' : 'g'} note={reorder.data?.length ? 'Indents auto-raised' : 'All above reorder level'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'lots', label: 'Stock by lot' }, { key: 'stock', label: 'Stock by item' }, { key: 'grns', label: 'GRNs' }, { key: 'gate', label: 'Gate entries' }, { key: 'issues', label: 'Issues' }, { key: 'transfers', label: 'Transfers' }, { key: 'counts', label: 'Cycle counts' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'lots' && (
          <Card flex={3}>
            <div className="ct" style={{ flexWrap: 'wrap', gap: 10 }}>
              <span>Stock by lot</span>
              <input className="inp" style={{ width: 200, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} value={lq} onChange={(e) => setLq(e.target.value)} placeholder="Item, lot or heat no." aria-label="Search lots" />
            </div>
            <Table
              rowKey={(r) => `${r.item_code}-${r.warehouse_code}-${r.lot_id ?? 'none'}`}
              rows={lots.data?.data ?? []}
              empty={<EmptyState title={lots.isLoading ? 'Loading…' : 'No stock'} />}
              columns={[
                { key: 'i', header: 'Item', render: (r) => <b>{r.item_name}</b> },
                { key: 'l', header: 'Lot / heat no.', render: (r) => r.heat_no ?? r.lot_no ?? '—' },
                { key: 'b', header: 'Bin', render: (r) => (r.warehouse_kind === 'qc_hold' ? 'QC hold' : r.warehouse_kind === 'at_vendor' ? 'At vendor' : r.warehouse_code) },
                { key: 'q', header: 'Stock', num: true, render: (r) => formatQty(r.qty, r.uom) },
                { key: 'a', header: 'Age', render: (r) => `${r.age_days} d` },
                { key: 's', header: 'Status', render: (r) => { const p = lotStatus(r, reorderCodes); return <Pill tone={p.tone}>{p.label}</Pill>; } },
              ]}
            />
            {(lotPage > 1 || (lots.data?.data.length ?? 0) === LOT_PAGE) && (
              <div className="pager">
                <span>Page {lotPage}</span>
                <span className="btns">
                  <button className="btn sm" disabled={lotPage <= 1} onClick={() => setLotPage((p) => p - 1)}>Previous</button>
                  <button className="btn sm" disabled={(lots.data?.data.length ?? 0) < LOT_PAGE} onClick={() => setLotPage((p) => p + 1)}>Next</button>
                </span>
              </div>
            )}
          </Card>
        )}
        {tab === 'stock' && (
          <Card flex={3}>
            <div className="ct" style={{ flexWrap: 'wrap', gap: 10 }}>
              <span>Stock by item and location</span>
              <input className="inp" style={{ width: 200, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item" aria-label="Search stock" />
            </div>
            <Table
              rowKey={(r) => `${r.item_id}-${r.warehouse_id}`}
              rows={filtered}
              empty={<EmptyState title={stock.isLoading ? 'Loading…' : 'No stock'} />}
              columns={[
                { key: 'i', header: 'Item', render: (r) => <b>{r.item_name}</b> },
                { key: 'c', header: 'Code', render: (r) => r.item_code },
                { key: 'w', header: 'Location', render: (r) => r.warehouse_name },
                { key: 'q', header: 'Stock', num: true, render: (r) => formatQty(r.qty, r.uom) },
                { key: 'v', header: 'Value ₹', num: true, render: (r) => formatMoney(r.value_paise, { plain: true }) },
                { key: 's', header: 'Status', render: (r) => { const p = (reorder.data ?? []).some((x) => x.item_id === r.item_id) ? { label: 'Below reorder', tone: 'r' as const } : KIND_PILL[r.warehouse_kind] ?? { label: humanize(r.warehouse_kind), tone: 'n' as const }; return <Pill tone={p.tone}>{p.label}</Pill>; } },
              ]}
            />
          </Card>
        )}
        {tab === 'grns' && <ListCard<Grn> title="Goods receipts" path="/stores/grns" exportName="grns" defaultSort="-doc_date" columns={grnCols} searchPlaceholder="Search GRN or invoice no." onRowClick={(r) => router.push(`/stores/grns/${r.id}`)} />}
        {tab === 'issues' && <ListCard<Issue> title="Material issues" path="/stores/issues" exportName="material-issues" defaultSort="-doc_date" columns={issueCols} searchPlaceholder="Search issue no." />}
        {tab === 'transfers' && <ListCard<Transfer> title="Stock transfers" path="/stores/transfers" exportName="stock-transfers" defaultSort="-doc_date" columns={transferCols} searchPlaceholder="Search transfer no." />}
        {tab === 'counts' && <ListCard<CycleCount> title="Cycle counts" path="/stores/cycle-counts" exportName="cycle-counts" defaultSort="-doc_date" columns={countCols} searchPlaceholder="Search count no." onRowClick={(r) => router.push(`/stores/cycle-counts/${r.id}`)} />}
        {tab === 'gate' && <ListCard<Gate> title="Gate log" path="/stores/gate-entries" exportName="gate-entries" defaultSort="-doc_date" columns={gateCols} searchPlaceholder="Search entry or vehicle" />}
        <Card flex={2}>
          <CardTitle action="Gate log" onAction={() => setTab('gate')}>At the gate</CardTitle>
          {atGate.length === 0 && <EmptyState title="No vehicles inside" />}
          {atGate.slice(0, 4).map((g) => (
            <ListItem key={g.id} title={`${g.vehicle_no} · ${vendors.name(g.party_id)}`} subtitle={[g.party_doc_no, `in at ${formatTime(g.in_at)}`].filter(Boolean).join(' · ')} right={<StatusPill status={g.status} />} />
          ))}
          <div className="ct" style={{ marginTop: 14 }}>Waiting for inspection</div>
          {(queue.data?.incoming ?? []).length === 0 && <EmptyState title="No lots on QC hold" />}
          {(queue.data?.incoming ?? []).slice(0, 4).map((l) => (
            <ListItem key={l.id} title={l.grn.doc_no} subtitle="Cannot be issued until released" right={<Pill tone="a">QC hold</Pill>} />
          ))}
          {issueWo.data && (
            <>
              <div className="ct" style={{ marginTop: 14 }}>
                <span>{`Issue list — ${issueWo.data.doc_no}`}</span>
                {can(me.data, 'material_issue', 'create') && <button onClick={() => setIssue({ woId: issueWo.data!.id })}>Issue now</button>}
              </div>
              {issueWo.data.materials.filter((m) => Number(m.required_qty) > Number(m.issued_qty)).map((m) => {
                const avail = (stock.data ?? []).filter((s) => s.item_id === m.item_id && s.warehouse_kind === 'stores').reduce((a, s) => a + s.qty, 0);
                const need = Number(m.required_qty) - Number(m.issued_qty);
                const lot = (allLots.data?.data ?? []).filter((l) => l.item_code === items.code(m.item_id) && l.warehouse_kind === 'stores').sort((a, b) => b.age_days - a.age_days)[0];
                return (
                  <div key={m.id}>
                    <ListItem title={items.name(m.item_id)} subtitle={lot ? `Lot ${lot.heat_no ?? lot.lot_no} · oldest first` : 'No released lot'} right={<b>{formatQty(need, m.uom)}</b>} />
                    {avail < need && <div className="note pr" style={{ marginTop: 6 }}>Only {formatQty(avail, m.uom)} available. Planner is informed.</div>}
                  </div>
                );
              })}
            </>
          )}
          {(reorder.data ?? []).length > 0 && <div className="note pr" style={{ marginTop: 10 }}>{reorder.data!.length} items below reorder level. Indents are raised automatically.</div>}
        </Card>
      </Row>
      <GateEntry open={gate} onClose={() => setGate(false)} />
      {issue && <IssueMaterial open onClose={() => setIssue(null)} stock={stock.data ?? []} workOrderId={issue.woId} />}
      {transfer && <TransferStock open onClose={() => setTransfer(false)} stock={stock.data ?? []} />}
      {count && <NewCycleCount open onClose={() => setCount(false)} stock={stock.data ?? []} />}
    </>
  );
}
