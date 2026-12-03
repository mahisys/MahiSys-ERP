'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, ListItem, Modal, Pill, Row, StatusPill, Table, Tabs, formatDate, formatMoney, formatQty, humanize, useToast, type Tone } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { openFile, post, uploadFile, type Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe, type MasterRow } from '@/lib/hooks';
import { drawingMime, nextRevision } from '@/lib/drawings';
import { useQueryClient } from '@tanstack/react-query';
import type { WorkOrder } from '@/lib/types';
import { entityDef } from '@/lib/masters';
import { MasterForm } from '../../../masters/_components/MasterForm';
import { NewBomForm, NewRoutingForm, type ExistingBomLine, type ExistingOp } from '../../_components/BomRoutingForms';

interface TreeNode { level: number; item_id: string; code: string; name: string; uom: string; qty: number; line_kind: string; scrap_percent: number; children: TreeNode[] }
interface RoutingOp { id: string; seq: number; name: string; work_centre_id: string; setup_minutes: string; cycle_minutes: string; is_outside: boolean; jobwork_vendor_id: string | null; jobwork_rate_paise?: string | null; is_inspection_point: boolean }
interface ItemDetail {
  item: MasterRow & { type: string; uom: string; standard_cost_paise?: string; production_mode?: string; updated_at: string };
  boms: { id: string; revision: number; status: string; created_at?: string; lines: ExistingBomLine[] }[];
  routing: { id: string; revision: number; operations: RoutingOp[] } | null;
  drawing: { id: string; number: string; title: string; revisions: { id: string; revision: string; status: string; released_at: string | null; created_at: string; file_id: string | null }[] } | null;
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
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const [upload, setUpload] = useState<{ revision: string; file: File | null; number: string; title: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState<'bom' | 'routing' | 'item' | null>(null);
  const releaseBom = useAction<string>((bid) => `/engineering/boms/${bid}/release`, { body: () => ({}), invalidate: ['/engineering/items'], success: 'BOM released. Planning and costing now use it.' });
  const release = useAction<string>((rid) => `/engineering/drawing-revisions/${rid}/release`, { body: () => ({}), invalidate: [`/engineering/items/${id}`, '/production'], success: 'Revision released. Open job cards now show it on the shop floor.' });
  const ecns = useApi<Ecn[]>('/engineering/ecns');
  const stock = useApi<StockRow[]>('/stores/stock');
  const wcs = useLookup('work_centre');
  const bomItems = useLookup('item');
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

  async function doUpload() {
    if (!upload?.file || !d.data) return;
    const mime = drawingMime(upload.file.name);
    if (!mime) return toast('Choose a PDF, DXF or PNG file.', 'bad');
    setUploading(true);
    try {
      const dr = d.data.drawing;
      if (dr) {
        const f = await uploadFile(upload.file, 'drawing', dr.id, mime);
        await post(`/engineering/drawings/${dr.id}/revisions`, { revision: upload.revision.trim(), file_id: f.id });
      } else {
        const f = await uploadFile(upload.file, 'item', id, mime);
        await post('/engineering/drawings', { item_id: id, number: upload.number.trim(), title: upload.title.trim(), revision: upload.revision.trim(), file_id: f.id });
      }
      await qc.invalidateQueries({ queryKey: [`/engineering/items/${id}`] });
      toast(`Revision ${upload.revision.trim()} uploaded as a draft. Release it to show it on the shop floor.`, 'ok');
      setUpload(null);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setUploading(false);
    }
  }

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
      <CardTitle action={can(me.data, 'routing', 'create') ? (routing ? 'Change routing' : '+ New routing') : undefined} onAction={() => setForm('routing')}>
        Routing{routing ? ` — rev ${routing.revision}` : ''}
      </CardTitle>
      {!routing && <EmptyState title="No released routing">{item.make_or_buy === 'make' ? 'Add the operations so work orders get job cards.' : 'Bought-out items have no routing.'}</EmptyState>}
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
            {can(me.data, 'item', 'edit') && <Button onClick={() => setForm('item')}>Edit item</Button>}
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
            <CardTitle action={can(me.data, 'bom', 'create') ? '+ New BOM' : undefined} onAction={() => setForm('bom')}>
              Bill of materials — {levels} {levels === 1 ? 'level' : 'levels'}
            </CardTitle>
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
            {boms.length > 0 && (
              <>
                <div className="ct" style={{ marginTop: 18 }}>BOM revisions</div>
                {boms.map((b) => (
                  <ListItem
                    key={b.id}
                    title={<>Rev {b.revision} <StatusPill status={b.status} /></>}
                    subtitle={b.lines.map((l) => `${bomItems.code(l.child_item_id)} × ${formatQty(l.qty, l.uom)}${Number(l.scrap_percent) ? ` (+${Number(l.scrap_percent)}%)` : ''}`).join(', ')}
                    right={b.status === 'draft' && can(me.data, 'bom', 'approve') ? <Button small disabled={releaseBom.isPending} onClick={() => releaseBom.mutate(b.id)}>Release</Button> : null}
                  />
                ))}
                {boms.some((b) => b.status === 'draft') && <div className="note pa" style={{ marginTop: 10 }}>A draft BOM is not used until it is released. Releasing it replaces the current released BOM.</div>}
              </>
            )}
          </Card>
        )}
        {tab === 'drawings' && (
          <Card flex={3}>
            <CardTitle
              action={can(me.data, 'drawing', 'create') ? (drawing ? 'Upload revision' : 'Add drawing') : undefined}
              onAction={() => setUpload({ revision: nextRevision(drawing?.revisions.map((r) => r.revision) ?? []), file: null, number: item.code, title: item.name })}
            >
              {drawing ? `${drawing.number} · ${drawing.title}` : 'Drawings'}
            </CardTitle>
            <Table rowKey={(r) => r.id} rows={drawing?.revisions ?? []} empty={<EmptyState title="No drawing on file">Add the drawing so operators see it on their job card.</EmptyState>} columns={[
              { key: 'r', header: 'Revision', render: (r) => <b>Rev {r.revision}</b> },
              { key: 'f', header: 'File', render: (r) => (r.file_id ? <button className="link" onClick={() => openFile(r.file_id!).catch((e: Error) => toast(e.message, 'bad'))}>Open file</button> : <span className="m">No file</span>) },
              { key: 'c', header: 'Added', render: (r) => formatDate(r.created_at) },
              { key: 'rl', header: 'Released', render: (r) => formatDate(r.released_at) },
              { key: 's', header: 'Status', render: (r) => <StatusPill status={r.status} label={r.status === 'released' ? 'Released · shown on shop floor' : humanize(r.status)} /> },
              { key: 'x', header: '', render: (r) => (r.status === 'draft' && can(me.data, 'drawing', 'approve') ? <Button small disabled={release.isPending} onClick={() => release.mutate(r.id)}>Release</Button> : null) },
            ]} />
            {drawing && !released && <div className="note pa" style={{ marginTop: 12 }}>No revision is released yet, so operators see no drawing. Release the checked revision.</div>}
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
      <Modal
        open={!!upload}
        title={drawing ? `Upload revision · ${drawing.number}` : 'Add drawing'}
        onClose={() => setUpload(null)}
        actions={
          <Button variant="primary" disabled={uploading || !upload?.file || upload.file.size > 15 * 1024 * 1024 || !drawingMime(upload.file.name) || !upload.revision.trim() || (!drawing && (!upload.number.trim() || !upload.title.trim())) || (!!drawing && drawing.revisions.some((r) => r.revision.toUpperCase() === upload!.revision.trim().toUpperCase()))} onClick={doUpload}>
            {uploading ? 'Uploading…' : 'Upload'}
          </Button>
        }
      >
        {upload && (
          <>
            {!drawing && (
              <>
                <Field label="Drawing number" id="dw-no"><input id="dw-no" className="inp" value={upload.number} onChange={(e) => setUpload({ ...upload, number: e.target.value })} /></Field>
                <Field label="Title" id="dw-title"><input id="dw-title" className="inp" value={upload.title} onChange={(e) => setUpload({ ...upload, title: e.target.value })} /></Field>
              </>
            )}
            <Field label="Revision" id="dw-rev"><input id="dw-rev" className="inp" value={upload.revision} maxLength={8} onChange={(e) => setUpload({ ...upload, revision: e.target.value.toUpperCase() })} /></Field>
            {drawing?.revisions.some((r) => r.revision.toUpperCase() === upload.revision.trim().toUpperCase()) && <div className="err" style={{ marginTop: -6, marginBottom: 10 }}>Revision {upload.revision} already exists.</div>}
            <Field label="Drawing file (PDF, DXF or PNG, up to 15 MB)" id="dw-file">
              <input id="dw-file" className="inp" type="file" accept=".pdf,.dxf,.png,application/pdf,image/png,application/dxf" onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] ?? null })} />
            </Field>
            {upload.file && !drawingMime(upload.file.name) && <div className="err">Choose a PDF, DXF or PNG file.</div>}
            {upload.file && upload.file.size > 15 * 1024 * 1024 && <div className="err">This file is larger than 15 MB.</div>}
            <div className="sub">The new revision is saved as a draft. Operators keep seeing the released revision until someone with approval rights releases this one.</div>
          </>
        )}
      </Modal>
      <Modal open={newEcn} title="New engineering change note" onClose={() => setNewEcn(false)} actions={<Button variant="primary" disabled={ecn.description.length < 3 || !ecn.to_revision || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => setNewEcn(false) })}>Raise change note</Button>}>
        <Field label="What changes" id="ecn-d"><input id="ecn-d" className="inp" value={ecn.description} onChange={(e) => setEcn({ ...ecn, description: e.target.value })} placeholder="For example: bore tolerance tightened to +0.03" /></Field>
        <Field label="New revision" id="ecn-r"><input id="ecn-r" className="inp" value={ecn.to_revision} onChange={(e) => setEcn({ ...ecn, to_revision: e.target.value })} /></Field>
        <Field label="Work in progress" id="ecn-w"><Select id="ecn-w" value={ecn.wip_decision} onChange={(v) => setEcn({ ...ecn, wip_decision: v })} options={[{ value: 'use_up', label: 'Use up' }, { value: 'rework', label: 'Rework' }, { value: 'scrap', label: 'Scrap' }]} /></Field>
      </Modal>
      {form === 'item' && <MasterForm def={entityDef('item')!} row={item} onClose={() => setForm(null)} />}
      {form === 'bom' && <NewBomForm itemId={id} itemCode={item.code} revision={(boms[0]?.revision ?? 0) + 1} copyFrom={(boms.find((b) => b.status === 'released') ?? boms[0])?.lines} onClose={() => setForm(null)} />}
      {form === 'routing' && <NewRoutingForm itemId={id} itemCode={item.code} copyFrom={routing?.operations as ExistingOp[] | undefined} onClose={() => setForm(null)} />}
    </>
  );
}
