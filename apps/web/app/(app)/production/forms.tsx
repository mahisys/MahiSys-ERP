'use client';
/** Production write screens: new work order, downtime log, shift handover. */
import { useState } from 'react';
import { Button, Card, CardTitle, EmptyState, ListItem, Modal, Pill, Table, formatDate, formatDateTime, formatTime, humanize } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import type { JobCard, Machine, SalesOrder } from '@/lib/types';

const half = { flex: '1 1 150px', minWidth: 0 } as const;

/** Local date-time input value (YYYY-MM-DDTHH:MM) → ISO with offset. */
function localToIso(v: string) {
  return new Date(v).toISOString();
}
function nowLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

export function NewWorkOrder({ open, onClose, plantId }: { open: boolean; onClose: () => void; plantId: string | null }) {
  const me = useMe();
  const items = useLookup('item');
  const plants = me.data?.plants ?? [];
  const orders = useApi<Paged<SalesOrder>>(open ? '/sales/orders' : null, { pageSize: 200, sort: '-doc_date' });
  const empty = { plant_id: '', item_id: '', qty: '', planned_start: istToday(), planned_end: '', sales_order_id: '' };
  const [f, setF] = useState(empty);
  const plant = f.plant_id || plantId || '';
  const makeItems = items.rows.filter((i) => i.make_or_buy !== 'buy');
  const save = useAction<void, { doc_no: string }>(() => '/production/work-orders', {
    body: () => ({ plant_id: plant, item_id: f.item_id, qty: Number(f.qty), planned_start: f.planned_start || undefined, planned_end: f.planned_end || undefined, sales_order_id: f.sales_order_id || undefined }),
    invalidate: ['/production', '/planning'],
    success: (r) => `Work order ${r.doc_no} created as draft. Release it to make job cards.`,
  });
  const problem = !plant ? 'Choose the plant.' : !f.item_id ? 'Choose the item to make.' : !(Number(f.qty) > 0) ? 'Enter the quantity to make.' : f.planned_end && f.planned_start && f.planned_end < f.planned_start ? 'Finish date cannot be before the start date.' : null;
  const uom = String(items.map.get(f.item_id)?.uom ?? '');
  return (
    <Modal
      open={open}
      title="New work order"
      onClose={onClose}
      actions={
        <Button variant="primary" disabled={!!problem || save.isPending} title={problem ?? undefined} onClick={() => save.mutate(undefined, { onSuccess: () => { setF(empty); onClose(); } })}>
          {save.isPending ? 'Creating…' : 'Create work order'}
        </Button>
      }
    >
      {plants.length > 1 && (
        <Field label="Plant" id="wo-plant"><Select id="wo-plant" value={plant} onChange={(v) => setF({ ...f, plant_id: v })} options={plants.map((p) => ({ value: p.id, label: p.name }))} /></Field>
      )}
      <Field label="Item to make" id="wo-item"><Select id="wo-item" value={f.item_id} onChange={(v) => setF({ ...f, item_id: v })} options={makeItems.map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }))} placeholder={items.loading ? 'Loading items…' : 'Choose an item…'} /></Field>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={half}><Field label={`Quantity${uom ? ` (${uom})` : ''}`} id="wo-qty"><input id="wo-qty" className="inp" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field></div>
        <div style={half}><Field label="For sales order (optional)" id="wo-so"><Select id="wo-so" value={f.sales_order_id} onChange={(v) => setF({ ...f, sales_order_id: v })} options={(orders.data?.data ?? []).filter((o) => !['closed', 'cancelled', 'dispatched'].includes(o.status)).map((o) => ({ value: o.id, label: `${o.doc_no}${o.customer_name ? ` · ${o.customer_name}` : ''}` }))} placeholder="Stock / no order" /></Field></div>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={half}><Field label="Planned start" id="wo-ps"><input id="wo-ps" className="inp" type="date" value={f.planned_start} onChange={(e) => setF({ ...f, planned_start: e.target.value })} /></Field></div>
        <div style={half}><Field label="Planned finish" id="wo-pe"><input id="wo-pe" className="inp" type="date" value={f.planned_end} onChange={(e) => setF({ ...f, planned_end: e.target.value })} /></Field></div>
      </div>
      <div className="sub" style={{ marginTop: 0 }}>Material needs come from the released BOM. Job cards are made from the routing when you release the work order.</div>
      {problem && (f.item_id || f.qty) && <div className="note pa">{problem}</div>}
    </Modal>
  );
}

interface Downtime { id: string; machine_id: string; job_card_id: string | null; reason_code: string; start_at: string; note: string | null; breakdown_doc_no: string | null }

const REASONS = [
  { value: 'no_material', label: 'No material' },
  { value: 'no_operator', label: 'No operator' },
  { value: 'setup', label: 'Setup / changeover' },
  { value: 'power', label: 'Power cut' },
  { value: 'quality', label: 'Quality problem' },
  { value: 'breakdown', label: 'Breakdown' },
  { value: 'other', label: 'Other' },
];

function since(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} m`;
}

/** Machines stopped right now, with the reason; log a stop or end one. */
export function DowntimeCard({ plantId, machines, cards }: { plantId: string | null; machines: Machine[]; cards: JobCard[] }) {
  const me = useMe();
  const canEdit = can(me.data, 'job_card', 'edit');
  const machineLk = useLookup('machine');
  const list = useApi<Downtime[]>('/production/downtime', { plant_id: plantId ?? undefined }, { refetchInterval: 60_000 });
  const [open, setOpen] = useState(false);
  const empty = { machine_id: '', reason_code: '', job_card_id: '', start_at: nowLocal(), note: '' };
  const [f, setF] = useState(empty);
  const log = useAction<void>(() => '/production/downtime', {
    body: () => ({ machine_id: f.machine_id, reason_code: f.reason_code, job_card_id: f.job_card_id || undefined, start_at: localToIso(f.start_at), note: f.note.trim() || undefined }),
    invalidate: ['/production', '/maintenance', '/dashboard'],
    success: 'Stop logged. The machine shows as stopped until you end it.',
  });
  const end = useAction<string>((id) => `/production/downtime/${id}/end`, { body: () => ({}), invalidate: ['/production', '/dashboard'], success: 'Downtime ended. Machine is back to running.' });
  const code = (id: string) => machines.find((m) => m.id === id)?.code ?? machineLk.code(id);
  const machineCards = cards.filter((c) => c.machine_id === f.machine_id);
  const rows = list.data ?? [];
  const startOk = !!f.start_at && new Date(f.start_at).getTime() <= Date.now() + 60_000;
  return (
    <Card flex={1} style={{ minWidth: 0 }}>
      <CardTitle action={canEdit ? '+ Log a stop' : undefined} onAction={() => { setF({ ...empty, start_at: nowLocal() }); setOpen(true); }}>Machines stopped now</CardTitle>
      {rows.length === 0 && <EmptyState title={list.isLoading ? 'Loading…' : 'No machine is stopped'}>When a machine stops for material, setup or power, log it here so OEE counts it.</EmptyState>}
      {rows.map((r) => (
        <ListItem
          key={r.id}
          title={`${code(r.machine_id)} · ${REASONS.find((x) => x.value === r.reason_code)?.label ?? humanize(r.reason_code)}`}
          subtitle={`Since ${formatDateTime(r.start_at)} (${since(r.start_at)})${r.note ? ` · ${r.note}` : ''}`}
          right={r.breakdown_doc_no ? <Pill tone="r" title="Maintenance closes this from the breakdown ticket">{r.breakdown_doc_no}</Pill> : canEdit ? <Button small variant="primary" disabled={end.isPending} onClick={() => end.mutate(r.id)}>End now</Button> : <Pill tone="a">Stopped</Pill>}
        />
      ))}
      <Modal
        open={open}
        title="Log a machine stop"
        onClose={() => setOpen(false)}
        actions={
          <Button variant="primary" disabled={!f.machine_id || !f.reason_code || !startOk || log.isPending} onClick={() => log.mutate(undefined, { onSuccess: () => setOpen(false) })}>
            {log.isPending ? 'Saving…' : 'Log stop'}
          </Button>
        }
      >
        <Field label="Machine" id="dt-m"><Select id="dt-m" value={f.machine_id} onChange={(v) => setF({ ...f, machine_id: v, job_card_id: '' })} options={(machines.length ? machines : machineLk.rows).map((m) => ({ value: m.id, label: `${m.code} · ${m.name}` }))} /></Field>
        <Field label="Why did it stop" id="dt-r"><Select id="dt-r" value={f.reason_code} onChange={(v) => setF({ ...f, reason_code: v })} options={REASONS} /></Field>
        {f.reason_code === 'breakdown' && <div className="note pa" style={{ marginBottom: 12 }}>For a breakdown, also raise a breakdown ticket in Maintenance so a technician is called.</div>}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={half}><Field label="Stopped at" id="dt-s"><input id="dt-s" className="inp" type="datetime-local" value={f.start_at} onChange={(e) => setF({ ...f, start_at: e.target.value })} /></Field></div>
          <div style={half}><Field label="Job on the machine (optional)" id="dt-j"><Select id="dt-j" value={f.job_card_id} onChange={(v) => setF({ ...f, job_card_id: v })} options={machineCards.map((c) => ({ value: c.id, label: `${c.doc_no} · ${c.operation_name}` }))} placeholder={machineCards.length ? 'Choose…' : 'No job loaded'} /></Field></div>
        </div>
        {!startOk && f.start_at && <div className="err" role="alert" style={{ marginTop: -6, marginBottom: 10 }}>The stop time cannot be in the future.</div>}
        <Field label="Note (optional)" id="dt-n"><input id="dt-n" className="inp" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="For example: waiting for EN8 bar from stores" /></Field>
      </Modal>
    </Card>
  );
}

interface Handover { id: string; shift_code: string; date: string; notes: string; created_at: string; created_by: string | null }

/** Shift handover notes: what the next shift must know. */
export function HandoverCard({ plantId }: { plantId: string | null }) {
  const me = useMe();
  const canEdit = can(me.data, 'job_card', 'edit');
  const list = useApi<Handover[]>(plantId ? '/production/handovers' : null, { plant_id: plantId });
  const [f, setF] = useState({ shift_code: '', date: istToday(), notes: '' });
  const save = useAction<void>(() => '/production/handovers', {
    body: () => ({ plant_id: plantId, shift_code: f.shift_code, date: f.date, notes: f.notes.trim() }),
    invalidate: ['/production/handovers'],
    success: 'Handover saved for the next shift.',
  });
  return (
    <>
      {canEdit && (
        <Card flex={1} style={{ minWidth: 0 }}>
          <CardTitle>Hand over the shift</CardTitle>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div style={half}><Field label="Shift ending" id="ho-s"><Select id="ho-s" value={f.shift_code} onChange={(v) => setF({ ...f, shift_code: v })} options={[{ value: 'A', label: 'Shift A' }, { value: 'B', label: 'Shift B' }, { value: 'C', label: 'Shift C' }, { value: 'G', label: 'General shift' }]} /></Field></div>
            <div style={half}><Field label="Date" id="ho-d"><input id="ho-d" className="inp" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field></div>
          </div>
          <Field label="What the next shift must know" id="ho-n">
            <textarea id="ho-n" className="inp" rows={5} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Jobs half done, machines with problems, material waiting, safety points" />
          </Field>
          <Button variant="primary" disabled={!plantId || !f.shift_code || !f.date || f.notes.trim().length < 3 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => setF({ ...f, notes: '' }) })}>
            {save.isPending ? 'Saving…' : 'Save handover'}
          </Button>
        </Card>
      )}
      <Card flex={2} style={{ minWidth: 0 }}>
        <CardTitle>Recent handovers</CardTitle>
        <div className="stack-sm">
          <Table
            rowKey={(h) => h.id}
            rows={list.data ?? []}
            empty={<EmptyState title={list.isLoading ? 'Loading…' : 'No handovers yet'} />}
            columns={[
              { key: 'd', header: 'Date', render: (h) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(h.date)}</span> },
              { key: 's', header: 'Shift', render: (h) => <Pill tone="b">{h.shift_code}</Pill> },
              { key: 'n', header: 'Notes', render: (h) => <span style={{ whiteSpace: 'pre-wrap' }}>{h.notes}</span> },
              { key: 't', header: 'Written', render: (h) => <span style={{ whiteSpace: 'nowrap' }}>{formatTime(h.created_at)}</span> },
            ]}
          />
        </div>
      </Card>
    </>
  );
}
