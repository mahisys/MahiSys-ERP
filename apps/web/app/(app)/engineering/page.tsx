'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, EmptyState, KpiCard, PageHeader, Pill, Row, StatusPill, Table, Tabs, formatDate, humanize, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import type { Paged } from '@/lib/api';
import { can, useApi, useLookup, useMe } from '@/lib/hooks';
import { entityDef } from '@/lib/masters';
import { MasterForm } from '../masters/_components/MasterForm';
import type { MasterRow } from '@/lib/hooks';

interface Ecn { id: string; doc_no?: string; item_id: string; description: string; to_revision: string; wip_decision: string; status: string; created_at: string; impact?: unknown }

const TYPE_TONE: Record<string, 'b' | 'g' | 'a' | 'n' | 'c'> = { finished: 'b', semi_finished: 'c', raw: 'n', bought_out: 'g', consumable: 'n', tool: 'a', service: 'n' };

export default function EngineeringPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<'items' | 'ecns'>(params.get('tab') === 'ecns' ? 'ecns' : 'items');
  const ecns = useApi<Ecn[]>('/engineering/ecns');
  const me = useMe();
  // ?new=1&name=…&uom=… opens the new-item form (linked from an enquiry line that has no item yet).
  const [newItem, setNewItem] = useState(() => !!params.get('new'));
  const prefill = Object.fromEntries((['name', 'code', 'uom'] as const).flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])));
  const items = useLookup('item');
  const all = useApi<Paged<MasterRow>>('/masters/item', { pageSize: 500, sort: 'code' });
  const rows = all.data?.data ?? [];
  const cols: Column<MasterRow>[] = [
    { key: 'code', header: 'Code', sort: 'code', render: (r) => <b>{r.code}</b> },
    { key: 'name', header: 'Name', sort: 'name', render: (r) => r.name },
    { key: 'type', header: 'Type', sort: 'type', render: (r) => <Pill tone={TYPE_TONE[r.type as string] ?? 'n'}>{humanize(r.type as string)}</Pill> },
    { key: 'mb', header: 'Source', sort: 'make_or_buy', render: (r) => humanize(r.make_or_buy as string) },
    { key: 'uom', header: 'Unit', render: (r) => String(r.uom).toLowerCase() },
    { key: 'hsn', header: 'HSN', render: (r) => (r.hsn as string) ?? '—' },
    { key: 'lt', header: 'Lead time', num: true, render: (r) => `${r.lead_time_days ?? 0} d` },
  ];
  return (
    <>
      <PageHeader
        title="Engineering"
        sub="Item master, bills of materials, routings, drawings and change notes"
        actions={can(me.data, 'item', 'create') ? <Button variant="primary" onClick={() => setNewItem(true)}>+ New item</Button> : undefined}
      />
      <Row>
        <KpiCard label="Items" value={all.data?.total ?? '—'} tone="b" note={`${rows.filter((r) => r.type === 'finished').length} finished goods`} />
        <KpiCard label="Made in-house" value={rows.filter((r) => r.make_or_buy === 'make').length} tone="m" note="With BOM and routing" />
        <KpiCard label="Inspection required" value={rows.filter((r) => r.inspection_required).length} tone="a" note="Lots go on QC hold at GRN" />
        <KpiCard label="Change notes" value={ecns.data?.length ?? 0} tone="g" note={`${(ecns.data ?? []).filter((e) => e.status !== 'released' && e.status !== 'closed').length} open`} />
      </Row>
      <Tabs tabs={[{ key: 'items', label: 'Items' }, { key: 'ecns', label: 'Change notes' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'items' ? (
          <ListCard<MasterRow> title="Item master" path="/masters/item" exportName="items" defaultSort="code" columns={cols} searchPlaceholder="Search code or name" onRowClick={(r) => router.push(`/engineering/items/${r.id}`)} />
        ) : (
          <Card flex={3}>
            <CardTitle>Engineering change notes</CardTitle>
            <Table rowKey={(e) => e.id} rows={ecns.data ?? []} onRowClick={(e) => router.push(`/engineering/items/${e.item_id}?tab=ecns`)} empty={<EmptyState title="No change notes yet" />} columns={[
              { key: 'n', header: 'ECN', render: (e) => <b>{e.doc_no ?? e.id.slice(0, 8)}</b> },
              { key: 'i', header: 'Item', render: (e) => items.name(e.item_id) },
              { key: 'd', header: 'Change', render: (e) => e.description },
              { key: 'r', header: 'To rev', render: (e) => e.to_revision },
              { key: 'w', header: 'WIP', render: (e) => humanize(e.wip_decision) },
              { key: 'dt', header: 'Raised', render: (e) => formatDate(e.created_at) },
              { key: 's', header: 'Status', render: (e) => <StatusPill status={e.status} /> },
            ]} />
          </Card>
        )}
      </Row>
      {newItem && <MasterForm def={entityDef('item')!} prefill={prefill} onClose={() => setNewItem(false)} onSaved={(r) => router.push(`/engineering/items/${r.id}`)} />}
    </>
  );
}
