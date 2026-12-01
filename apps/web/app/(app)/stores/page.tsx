'use client';
import { useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, KpiCard, ListItem, Modal, PageHeader, Pill, Row, StatusPill, Table, Tabs, formatDate, formatMoney, formatQty, formatTime, humanize, type Column } from '@mahisys/ui';
import { t } from '@mahisys/i18n';
import { ListCard } from '@/components/ListCard';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';
import type { DocRow, JobCard } from '@/lib/types';

interface StockRow { item_id: string; item_code: string; item_name: string; uom: string; warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_kind: string; qty: number; value_paise: string }
interface Grn extends DocRow { vendor_id: string; warehouse_id: string; vendor_invoice_no: string | null }
interface Gate extends DocRow { direction: 'in' | 'out'; vehicle_no: string; driver_name: string | null; party_type: string | null; party_id: string | null; against_type: string | null; party_doc_no: string | null; in_at: string; out_at: string | null }
interface Reorder { item_id: string; code?: string; name?: string; qty?: number; reorder_level?: number }
interface Queue { incoming: { id: string; grn: { doc_no: string } }[]; final: unknown[] }

type Tab = 'stock' | 'grns' | 'gate';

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
  const [tab, setTab] = useState<Tab>('stock');
  const [gate, setGate] = useState(false);
  const [q, setQ] = useState('');
  const stock = useApi<StockRow[]>('/stores/stock');
  const reorder = useApi<Reorder[]>('/stores/reorder');
  const grns = useApi<Paged<Grn>>('/stores/grns', { pageSize: 500, sort: '-doc_date' });
  const gates = useApi<Paged<Gate>>('/stores/gate-entries', { pageSize: 20, sort: '-doc_date' });
  const queue = useApi<Queue>('/quality/queue');
  const ready = useApi<JobCard[]>('/production/job-cards', { status: 'ready' });
  const vendors = useLookup('vendor');
  const warehouses = useLookup('warehouse');

  const k = useMemo(() => {
    const rows = stock.data ?? [];
    const valued = rows.filter((r) => r.warehouse_kind !== 'customer_owned');
    return { value: valued.reduce((s, r) => s + BigInt(r.value_paise), 0n), items: new Set(rows.map((r) => r.item_id)).size, hold: rows.filter((r) => r.warehouse_kind === 'qc_hold').length };
  }, [stock.data]);
  const atGate = (gates.data?.data ?? []).filter((g) => !g.out_at && g.direction === 'in');
  const filtered = (stock.data ?? []).filter((r) => !q || `${r.item_code} ${r.item_name}`.toLowerCase().includes(q.toLowerCase()));

  const grnCols: Column<Grn>[] = [
    { key: 'n', header: 'GRN', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'v', header: 'Vendor', sort: 'vendor_id', render: (r) => vendors.name(r.vendor_id) },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'w', header: 'Warehouse', render: (r) => warehouses.name(r.warehouse_id) },
    { key: 'i', header: 'Vendor invoice', render: (r) => r.vendor_invoice_no ?? '—' },
    { key: 's', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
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
            <Button onClick={() => setTab('grns')}>GRN register</Button>
          </>
        }
      />
      <Row>
        <KpiCard label="Stock value" value={formatMoney(k.value, { compact: true })} tone="a" note="Weighted average, from the stock ledger" />
        <KpiCard label="Lots on QC hold" value={queue.data?.incoming.length ?? 0} tone="b" note={`${atGate.length} vehicles at gate`} />
        <KpiCard label="Issues pending" value={ready.data?.length ?? 0} tone="b" note="Job cards ready for material" />
        <KpiCard label="Below reorder" value={reorder.data?.length ?? 0} tone={reorder.data?.length ? 'r' : 'g'} note={reorder.data?.length ? 'Indents auto-raised' : 'All above reorder level'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'stock', label: 'Stock statement' }, { key: 'grns', label: 'GRNs' }, { key: 'gate', label: 'Gate entries' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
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
        {tab === 'grns' && <ListCard<Grn> title="Goods receipts" path="/stores/grns" exportName="grns" defaultSort="-doc_date" columns={grnCols} searchPlaceholder="Search GRN or invoice no." />}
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
          {(reorder.data ?? []).length > 0 && <div className="note pr" style={{ marginTop: 10 }}>{reorder.data!.length} items below reorder level. Indents are raised automatically.</div>}
        </Card>
      </Row>
      <GateEntry open={gate} onClose={() => setGate(false)} />
    </>
  );
}
