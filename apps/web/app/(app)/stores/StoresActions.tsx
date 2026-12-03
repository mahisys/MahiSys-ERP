'use client';
/** Stores action modals: issue material to a work order, move stock between stores, schedule a cycle count. */
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, EmptyState, Modal, Pill, formatQty, unitLabel } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';
import { parseQty } from '@/lib/notes';
import type { DocRow } from '@/lib/types';
import { Cell, Fields, n, round4 } from '../purchase/shared';

export interface StockRow { item_id: string; item_code: string; item_name: string; uom: string; warehouse_id: string; warehouse_code: string; warehouse_name: string; warehouse_kind: string; qty: number; value_paise: string }
interface WoDetail { id: string; doc_no: string; item_id: string; plant_id: string; materials: { id: string; item_id: string; required_qty: string; issued_qty: string; uom: string }[] }
interface Lot { id: string; lot_no: string; heat_no: string | null; qty: number; qc_status: string }

/** Material issue against a released work order; lots are picked oldest first unless one is chosen. */
export function IssueMaterial({ open, onClose, stock, workOrderId }: { open: boolean; onClose: () => void; stock: StockRow[]; workOrderId?: string }) {
  const items = useLookup('item');
  const warehouses = useLookup('warehouse');
  const plantId = usePlantId();
  const [mode, setMode] = useState<'wo' | 'dept'>('wo');
  const [dept, setDept] = useState('');
  const [dLines, setDLines] = useState<Array<{ item_id: string; qty: string }>>([{ item_id: '', qty: '' }]);
  const [woId, setWoId] = useState(workOrderId ?? '');
  const [whId, setWhId] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const wos = useApi<Paged<DocRow & { item_id: string }>>(open ? '/production/work-orders' : null, { pageSize: 100, sort: 'planned_start', filter: JSON.stringify({ status: ['released', 'in_progress'] }) });
  const wo = useApi<WoDetail>(woId ? `/production/work-orders/${woId}` : null);
  useEffect(() => { if (open && workOrderId) setWoId(workOrderId); }, [open, workOrderId]);
  const stores = warehouses.rows.filter((w) => w.kind === 'stores');
  useEffect(() => { if (!whId && stores.length) setWhId(stores[0].id); }, [stores, whId]);
  const pending = (wo.data?.materials ?? []).filter((m) => n(m.required_qty) - n(m.issued_qty) > 1e-9);
  useEffect(() => { setQty(Object.fromEntries(pending.map((m) => [m.id, String(round4(n(m.required_qty) - n(m.issued_qty)))]))); }, [wo.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = pending.map((m) => {
    const q = parseQty(qty[m.id] ?? '');
    const avail = stock.filter((s) => s.item_id === m.item_id && s.warehouse_id === whId).reduce((a, s) => a + s.qty, 0);
    return { m, q, avail, short: q > avail + 1e-9 };
  });
  const used = rows.filter((r) => r.q > 0);
  const deptRows = dLines.map((l) => ({ ...l, q: parseQty(l.qty), avail: stock.filter((x) => x.item_id === l.item_id && x.warehouse_id === whId).reduce((a, x) => a + x.qty, 0) }));
  const deptUsed = deptRows.filter((l) => l.item_id && l.q > 0);
  const deptShort = deptRows.some((l) => l.item_id && l.q > l.avail + 1e-9);
  const save = useAction<void, { doc_no: string }>(() => '/stores/issues', {
    body: () => (mode === 'wo'
      ? { work_order_id: woId, warehouse_id: whId || undefined, doc_date: istToday(), lines: used.map((r) => ({ item_id: r.m.item_id, qty: r.q })) }
      : { department: dept.trim(), plant_id: plantId, warehouse_id: whId || undefined, doc_date: istToday(), lines: deptUsed.map((l) => ({ item_id: l.item_id, qty: l.q })) }),
    invalidate: ['/stores', '/production', '/accounts'],
    success: (r) => (mode === 'wo' ? `Issue ${r.doc_no} saved. Stock is moved to ${wo.data?.doc_no ?? 'the work order'}.` : `Issue ${r.doc_no} saved. The cost is booked as an expense for ${dept.trim()}.`),
  });
  const canSave = mode === 'wo' ? !!woId && used.length > 0 && !rows.some((r) => r.short) : !!dept.trim() && !!plantId && deptUsed.length > 0 && !deptShort;
  return (
    <Modal open={open} title="Issue material" onClose={onClose} actions={<Button variant="primary" disabled={!canSave || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>{save.isPending ? 'Saving…' : 'Issue material'}</Button>}>
      <Field label="Issue to" id="is-mode"><Select id="is-mode" value={mode} onChange={(v) => setMode(v as 'wo' | 'dept')} options={[{ value: 'wo', label: 'A work order (material for production)' }, { value: 'dept', label: 'A department (consumables, spares, tools)' }]} /></Field>
      {mode === 'wo' && <Field label="Work order" id="is-wo"><Select id="is-wo" value={woId} onChange={setWoId} options={(wos.data?.data ?? []).map((w) => ({ value: w.id, label: `${w.doc_no} · ${items.code(w.item_id)}` }))} placeholder="Choose a released work order…" /></Field>}
      <Field label="Issue from" id="is-wh"><Select id="is-wh" value={whId} onChange={setWhId} options={stores.map((w) => ({ value: w.id, label: `${w.name} (${w.code})` }))} /></Field>
      {mode === 'dept' && (
        <>
          <Field label="Department" id="is-dept"><input id="is-dept" className="inp" value={dept} onChange={(e) => setDept(e.target.value)} placeholder="Maintenance, Tool room, Quality…" /></Field>
          {deptRows.map((l, i) => (
            <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-end' }}>
              <Field label="Item" id={`is-di-${i}`}><Select id={`is-di-${i}`} value={l.item_id} onChange={(v) => setDLines(dLines.map((x, j) => (j === i ? { ...x, item_id: v } : x)))} options={items.rows.map((it) => ({ value: it.id, label: `${it.code} · ${it.name}` }))} placeholder="Choose an item…" /></Field>
              <Field label={l.item_id ? `Qty (in store ${formatQty(l.avail)})` : 'Qty'} id={`is-dq-${i}`}><input id={`is-dq-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => setDLines(dLines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} style={l.item_id && l.q > l.avail + 1e-9 ? { borderColor: '#E0364C' } : undefined} /></Field>
            </div>
          ))}
          <Button onClick={() => setDLines([...dLines, { item_id: '', qty: '' }])}>+ Add another item</Button>
          {deptShort && <div className="note pr">Not enough stock for a line. Lower the quantity.</div>}
          <div className="note pb" style={{ marginTop: 8 }}>The cost goes straight to expense (Stock Adjustment account) because there is no work order to absorb it.</div>
        </>
      )}
      {mode === 'wo' && woId && wo.data && pending.length === 0 && <EmptyState title="All material issued">Everything on the bill of materials for {wo.data.doc_no} has been issued.</EmptyState>}
      {mode === 'wo' && rows.map((r) => (
        <div key={r.m.id} style={{ borderBottom: '1px solid #EEF1F8', paddingBottom: 4, marginBottom: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <b>{items.code(r.m.item_id)} <small style={{ color: '#6B7499', fontWeight: 400 }}>{items.name(r.m.item_id)}</small></b>
            <Pill tone={r.short ? 'r' : 'g'}>{`In store ${formatQty(r.avail, r.m.uom)}`}</Pill>
          </div>
          <Field label={`Issue qty (${unitLabel(r.m.uom)}) · still needed ${formatQty(round4(n(r.m.required_qty) - n(r.m.issued_qty)))}`} id={`is-q-${r.m.id}`}>
            <input id={`is-q-${r.m.id}`} className="inp" inputMode="decimal" value={qty[r.m.id] ?? ''} onChange={(e) => setQty({ ...qty, [r.m.id]: e.target.value })} style={r.short ? { borderColor: '#E0364C' } : undefined} />
          </Field>
        </div>
      ))}
      {mode === 'wo' && rows.some((r) => r.short) && <div className="note pr">Not enough released stock for a line. Lower the quantity; held or rejected lots cannot be issued.</div>}
      <div className="note pb" style={{ marginTop: 8 }}>Lots are taken oldest first (earliest expiry first for shelf-life items). </div>
    </Modal>
  );
}

/** Move stock from one store to another (not into or out of QC hold — that happens through inspection). */
export function TransferStock({ open, onClose, stock }: { open: boolean; onClose: () => void; stock: StockRow[] }) {
  const items = useLookup('item');
  const warehouses = useLookup('warehouse');
  const [itemId, setItemId] = useState('');
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [lotId, setLotId] = useState('');
  const [qty, setQty] = useState('');
  const movable = stock.filter((s) => s.qty > 0 && s.warehouse_kind !== 'qc_hold');
  const itemOptions = useMemo(() => [...new Map(movable.map((s) => [s.item_id, `${s.item_code} · ${s.item_name}`])).entries()].map(([value, label]) => ({ value, label })), [movable]);
  const fromRows = movable.filter((s) => s.item_id === itemId);
  const lots = useApi<Lot[]>(itemId && fromId ? `/stores/stock/${itemId}/lots` : null, { warehouse_id: fromId });
  useEffect(() => { setFromId((fromRows.length === 1 ? fromRows[0] : fromRows.find((s) => s.warehouse_kind === 'stores'))?.warehouse_id ?? ''); setLotId(''); }, [itemId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLotId(lots.data?.[0]?.id ?? ''); }, [lots.data]);
  const avail = lotId ? lots.data?.find((l) => l.id === lotId)?.qty ?? 0 : fromRows.find((s) => s.warehouse_id === fromId)?.qty ?? 0;
  const q = parseQty(qty);
  const uom = String(items.map.get(itemId)?.uom ?? '');
  const lotNeeded = (lots.data?.length ?? 0) > 0;
  const ok = itemId && fromId && toId && fromId !== toId && q > 0 && q <= avail + 1e-9 && (!lotNeeded || lotId);
  const save = useAction<void, { doc_no: string }>(() => '/stores/transfers', {
    body: () => ({ from_warehouse_id: fromId, to_warehouse_id: toId, item_id: itemId, lot_id: lotId || undefined, qty: q, doc_date: istToday() }),
    invalidate: ['/stores'],
    success: (r) => `Transfer ${r.doc_no} done: ${formatQty(q, uom)} moved to ${warehouses.name(toId)}.`,
  });
  return (
    <Modal open={open} title="Move stock between stores" onClose={onClose} actions={<Button variant="primary" disabled={!ok || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setQty(''); onClose(); } })}>{save.isPending ? 'Saving…' : 'Move stock'}</Button>}>
      <Field label="Item" id="tr-i"><Select id="tr-i" value={itemId} onChange={setItemId} options={itemOptions} /></Field>
      <Fields>
        <Cell><Field label="From" id="tr-f"><Select id="tr-f" value={fromId} onChange={(v) => { setFromId(v); setLotId(''); }} options={fromRows.map((s) => ({ value: s.warehouse_id, label: `${s.warehouse_name} · ${formatQty(s.qty, s.uom)}` }))} /></Field></Cell>
        <Cell><Field label="To" id="tr-t"><Select id="tr-t" value={toId} onChange={setToId} options={warehouses.rows.filter((w) => w.id !== fromId && w.kind !== 'qc_hold').map((w) => ({ value: w.id, label: `${w.name} (${w.code})` }))} /></Field></Cell>
      </Fields>
      {lotNeeded && (
        <Field label="Lot / heat no." id="tr-l"><Select id="tr-l" value={lotId} onChange={setLotId} options={(lots.data ?? []).map((l) => ({ value: l.id, label: `${l.lot_no}${l.heat_no ? ` · heat ${l.heat_no}` : ''} · ${formatQty(l.qty, uom)}` }))} /></Field>
      )}
      <Field label={`Quantity${uom ? ` (${unitLabel(uom)})` : ''}${fromId ? ` · available ${formatQty(avail)}` : ''}`} id="tr-q"><input id="tr-q" className="inp" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} style={q > avail + 1e-9 ? { borderColor: '#E0364C' } : undefined} /></Field>
      {q > avail + 1e-9 && <div className="note pr">Only {formatQty(avail, uom)} available there.</div>}
      <div className="note pb" style={{ marginTop: 8 }}>Stock on QC hold moves only through inspection, so it is not listed here.</div>
    </Modal>
  );
}

/** Schedule a cycle count: one store, the items to count. The storekeeper gets a task. */
export function NewCycleCount({ open, onClose, stock }: { open: boolean; onClose: () => void; stock: StockRow[] }) {
  const router = useRouter();
  const items = useLookup('item');
  const warehouses = useLookup('warehouse');
  const [whId, setWhId] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const inStore = stock.filter((s) => s.warehouse_id === whId && s.qty !== 0);
  useEffect(() => setPicked([]), [whId]);
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const save = useAction<void, { id: string; doc_no: string }>(() => '/stores/cycle-counts', {
    body: () => ({ warehouse_id: whId, doc_date: istToday(), item_ids: picked }),
    invalidate: ['/stores'],
    success: (r) => `Cycle count ${r.doc_no} scheduled for ${picked.length} item${picked.length === 1 ? '' : 's'}.`,
  });
  return (
    <Modal open={open} title="Schedule a cycle count" onClose={onClose} actions={<Button variant="primary" disabled={!whId || !picked.length || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => { onClose(); router.push(`/stores/cycle-counts/${r.id}`); } })}>{save.isPending ? 'Saving…' : 'Schedule count'}</Button>}>
      <Field label="Store to count" id="cc-w"><Select id="cc-w" value={whId} onChange={setWhId} options={warehouses.rows.map((w) => ({ value: w.id, label: `${w.name} (${w.code})` }))} /></Field>
      {whId && (
        <>
          <div className="ct" style={{ marginBottom: 4 }}>
            <span>Items in this store</span>
            {inStore.length > 0 && <button onClick={() => setPicked(picked.length === inStore.length ? [] : inStore.map((s) => s.item_id))}>{picked.length === inStore.length ? 'Clear' : 'Pick all'}</button>}
          </div>
          {inStore.length === 0 && <div className="sub">No stock recorded here. Add an item below to count it anyway.</div>}
          {inStore.map((s) => (
            <label key={s.item_id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 40, fontSize: 14 }}>
              <input type="checkbox" checked={picked.includes(s.item_id)} onChange={() => toggle(s.item_id)} /> <b>{s.item_code}</b> <span className="m">{s.item_name}</span>
            </label>
          ))}
          {picked.filter((id) => !inStore.some((s) => s.item_id === id)).map((id) => (
            <label key={id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 40, fontSize: 14 }}>
              <input type="checkbox" checked onChange={() => toggle(id)} /> <b>{items.code(id)}</b> <span className="m">{items.name(id)}</span>
            </label>
          ))}
          <Field label="Add another item" id="cc-x">
            <Select id="cc-x" value={extra} onChange={(v) => { if (v && !picked.includes(v)) setPicked([...picked, v]); setExtra(''); }} options={items.rows.filter((i) => !picked.includes(i.id)).map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }))} />
          </Field>
        </>
      )}
      <div className="note pb">The system quantity is noted now. The storekeeper counts and enters what is on the shelf; the stores head approves any difference.</div>
    </Modal>
  );
}
