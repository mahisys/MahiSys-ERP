'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, ListItem, Modal, Pill, Row, StatusPill, Table, Tabs, formatDate, formatMoney, formatQty, humanize, type Tone } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, type MasterRow } from '@/lib/hooks';
import type { WorkOrder } from '@/lib/types';

interface TreeNode { level: number; item_id: string; code: string; name: string; uom: string; qty: number; line_kind: string; scrap_percent: number; children: TreeNode[] }
interface RoutingOp { id: string; seq: number; name: string; work_centre_id: string; setup_minutes: string; cycle_minutes: string; is_outside: boolean; jobwork_vendor_id: string | null; is_inspection_point: boolean }
interface ItemDetail {
  item: MasterRow & { type: string; uom: string; standard_cost_paise?: string; production_mode?: string; updated_at: string };
  boms: { id: string; revision: number; status: string; lines: unknown[] }[];
  routing: { id: string; revision: number; operations: RoutingOp[] } | null;
  drawing: { id: string; number: string; title: string; revisions: { id: string; revision: string; status: string; released_at: string | null; created_at: string }[] } | null;
  whereUsed: { parent: MasterRow; qty?: string }[];
  tree: TreeNode[];
}
interface Ecn { id: string; doc_no?: string; item_id: string; description: string; to_revision: string; wip_decision: string; status: string; created_at: string }
interface StockRow { item_id: string; qty: number; uom: string; warehouse_kind: string }

const KIND: Record<string, { label: string; tone: Tone }> = { made: { label: 'Made', tone: 'b' }, bought: { label: 'Bought', tone: 'c' }, jobwork: { label: 'Job work', tone: 'a' }, phantom: { label: 'Phantom', tone: 'n' }, by_product: { label: 'By-product', tone: 'n' } };

function flatten(nodes: TreeNode[], out: TreeNode[] = []): TreeNode[] {
  for (const n of nodes) {
    out.push(n);
    flatten(n.children, out);
  }
  return out;
}

type Tab = 'bom' | 'routing' | 'drawings' | 'ecns' | 'used';

export default function ItemPage() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) || 'bom');
  const [newEcn, setNewEcn] = useState(false);
  const [ecn, setEcn] = useState({ description: '', to_revision: '', wip_decision: 'use_up' });
  const d = useApi<ItemDetail>(`/engineering/items/${id}`);
  const ecns = useApi<Ecn[]>('/engineering/ecns');
  const stock = useApi<StockRow[]>('/stores/stock');
  const wcs = useLookup('work_centre');
  const vendors = useLookup('vendor');
  const openWos = useApi<Paged<WorkOrder>>('/production/work-orders', { pageSize: 1, sort: '-doc_date', filter: JSON.stringify({ item_id: id, status: ['draft', 'released', 'in_progress'] }) });
  const save = useAction<void>(() => '/engineering/ecns', {
    body: () => ({ item_id: id, ...ecn, doc_date: istToday() }),
    invalidate: ['/engineering'],
    success: 'Change note raised. The impact list goes to engineering approval.',
  });
  const stockBy = useMemo(() => {
    const m = new Map<string, { qty: number; uom: string }>();
    for (const s of stock.data ?? []) {
      if (s.warehouse_kind === 'rejected') continue;
      const c = m.get(s.item_id) ?? { qty: 0, uom: s.uom };
      c.qty += s.qty;
      m.set(s.item_id, c);
    }
    return m;
  }, [stock.data]);

  if (d.error) return <EmptyState title="Could not open this item">{(d.error as Error).message}</EmptyState>;
  if (!d.data) return <EmptyState title="Loading…" />;
  const { item, routing, drawing, whereUsed, tree, boms } = d.data;
  const released = drawing?.revisions.find((r) => r.status === 'released');
  const rows = flatten(tree);
  const levels = rows.reduce((m, r) => Math.max(m, r.level), 0) + 1;
  const myEcns = (ecns.data ?? []).filter((e) => e.item_id === id);
  const openEcn = myEcns.find((e) => !['released', 'closed', 'rejected'].includes(e.status));
  const initials = item.code.replace(/[^A-Z]/gi, '').slice(0, 2).toUpperCase() || 'IT';

  const routingCard = (
    <Card flex={2}>
      <CardTitle>Routing{routing ? ` — rev ${routing.revision}` : ''}</CardTitle>
      {!routing && <EmptyState title="No released routing">Bought-out items have no routing.</EmptyState>}
      {routing?.operations.map((o) => (
        <ListItem
          key={o.id}
          title={`${o.seq} · ${o.name}`}
          subtitle={
            o.is_outside ? (
              <>
                <Pill tone="a">Outside</Pill> {vendors.name(o.jobwork_vendor_id)}
              </>
            ) : (
              `${wcs.name(o.work_centre_id)} · setup ${formatQty(o.setup_minutes)} min${o.is_inspection_point ? ' · inspection point' : ''}`
            )
          }
          right={<b>{o.is_outside ? 'Outside' : `${formatQty(o.cycle_minutes)} min`}</b>}
        />
      ))}
      {openEcn && (
        <div className="note pa" style={{ marginTop: 12 }}>
          <b>{openEcn.doc_no ?? 'ECN'}</b> · {openEcn.description} → rev {openEcn.to_revision}. Work in progress: {humanize(openEcn.wip_decision).toLowerCase()}.
        </div>
      )}
    </Card>
  );

  return (
    <>
      <DocHeader
        icon={initials}
        title={`${item.name} ${item.code}`}
        sub={[humanize(item.type), drawing ? `Drawing ${drawing.number}` : 'No drawing', `Unit ${String(item.uom).toLowerCase()}`].join(' · ')}
        pills={
          <>
            {released ? <Pill tone="g">{`Rev ${released.revision} · Released`}</Pill> : <Pill tone="a">No released drawing</Pill>}
            {item.production_mode && <Pill tone="b">{humanize(item.production_mode)}</Pill>}
            <Pill tone="c">{`Used in ${openWos.data?.total ?? 0} open work order${openWos.data?.total === 1 ? '' : 's'}`}</Pill>
          </>
        }
        meta={[
          { label: 'Released', value: formatDate(released?.released_at ?? null) },
          { label: 'BOM', value: boms[0] ? `Rev ${boms[0].revision} · ${humanize(boms[0].status)}` : '—' },
          { label: 'Std cost', value: formatMoney(item.standard_cost_paise) },
        ]}
        actions={
          <>
            <Button onClick={() => setTab('drawings')}>Drawings</Button>
            <Button variant="primary" onClick={() => setNewEcn(true)}>
              New change note
            </Button>
          </>
        }
      />
      <Tabs<Tab> tabs={[{ key: 'bom', label: 'Bill of materials' }, { key: 'routing', label: 'Routing' }, { key: 'drawings', label: 'Drawings' }, { key: 'ecns', label: 'Change notes' }, { key: 'used', label: 'Where used' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {(tab === 'bom' || tab === 'routing') && (
          <Card flex={3}>
            <CardTitle>Bill of materials — {levels} {levels === 1 ? 'level' : 'levels'}</CardTitle>
            <Table
              rowKey={(r) => `${r.level}-${r.item_id}`}
              rows={rows}
              empty={<EmptyState title="No bill of materials" />}
              columns={[
                { key: 'i', header: 'Item', render: (r) => <span style={{ paddingLeft: (r.level - 1) * 20 }}>{r.level > 1 ? '└ ' : ''}<Link href={`/engineering/items/${r.item_id}`}>{r.level === 1 ? <b>{r.name}</b> : r.name}</Link></span> },
                { key: 'q', header: 'Qty', render: (r) => `${formatQty(r.qty, r.uom)}${r.scrap_percent ? ` (+${r.scrap_percent}%)` : ''}` },
                { key: 't', header: 'Type', render: (r) => <Pill tone={KIND[r.line_kind]?.tone ?? 'n'}>{KIND[r.line_kind]?.label ?? humanize(r.line_kind)}</Pill> },
                { key: 's', header: 'Source', render: (r) => (r.line_kind === 'made' ? 'Work order' : r.line_kind === 'jobwork' ? 'Job-work challan' : 'Purchase') },
                { key: 'st', header: 'Stock', num: true, render: (r) => { const s = stockBy.get(r.item_id); return r.line_kind === 'made' && !s ? '—' : formatQty(s?.qty ?? 0, s?.uom ?? r.uom); } },
              ]}
            />
          </Card>
        )}
        {tab === 'drawings' && (
          <Card flex={3}>
            <CardTitle>{drawing ? `${drawing.number} · ${drawing.title}` : 'Drawings'}</CardTitle>
            <Table rowKey={(r) => r.id} rows={drawing?.revisions ?? []} empty={<EmptyState title="No drawing on file" />} columns={[
              { key: 'r', header: 'Revision', render: (r) => <b>Rev {r.revision}</b> },
              { key: 'c', header: 'Added', render: (r) => formatDate(r.created_at) },
              { key: 'rl', header: 'Released', render: (r) => formatDate(r.released_at) },
              { key: 's', header: 'Status', render: (r) => <StatusPill status={r.status} label={r.status === 'released' ? 'Released · shown on shop floor' : humanize(r.status)} /> },
            ]} />
          </Card>
        )}
        {tab === 'ecns' && (
          <Card flex={3}>
            <CardTitle>Change notes</CardTitle>
            <Table rowKey={(e) => e.id} rows={myEcns} empty={<EmptyState title="No change notes for this item" />} columns={[
              { key: 'n', header: 'ECN', render: (e) => <b>{e.doc_no ?? '—'}</b> },
              { key: 'd', header: 'Change', render: (e) => e.description },
              { key: 'r', header: 'To rev', render: (e) => e.to_revision },
              { key: 'w', header: 'WIP', render: (e) => humanize(e.wip_decision) },
              { key: 's', header: 'Status', render: (e) => <StatusPill status={e.status} /> },
            ]} />
          </Card>
        )}
        {tab === 'used' && (
          <Card flex={3}>
            <CardTitle>Where used</CardTitle>
            <Table rowKey={(w) => w.parent.id} rows={whereUsed} empty={<EmptyState title="Not used in any other BOM" />} columns={[
              { key: 'c', header: 'Parent item', render: (w) => <Link href={`/engineering/items/${w.parent.id}`}><b>{w.parent.code}</b> · {w.parent.name}</Link> },
              { key: 'q', header: 'Qty per', num: true, render: (w) => formatQty(w.qty ?? null) },
            ]} />
          </Card>
        )}
        {routingCard}
      </Row>
      <Modal open={newEcn} title="New engineering change note" onClose={() => setNewEcn(false)} actions={<Button variant="primary" disabled={ecn.description.length < 3 || !ecn.to_revision || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => setNewEcn(false) })}>Raise change note</Button>}>
        <Field label="What changes" id="ecn-d"><input id="ecn-d" className="inp" value={ecn.description} onChange={(e) => setEcn({ ...ecn, description: e.target.value })} placeholder="For example: bore tolerance tightened to +0.03" /></Field>
        <Field label="New revision" id="ecn-r"><input id="ecn-r" className="inp" value={ecn.to_revision} onChange={(e) => setEcn({ ...ecn, to_revision: e.target.value })} /></Field>
        <Field label="Work in progress" id="ecn-w"><Select id="ecn-w" value={ecn.wip_decision} onChange={(v) => setEcn({ ...ecn, wip_decision: v })} options={[{ value: 'use_up', label: 'Use up' }, { value: 'rework', label: 'Rework' }, { value: 'scrap', label: 'Scrap' }]} /></Field>
      </Modal>
    </>
  );
}
