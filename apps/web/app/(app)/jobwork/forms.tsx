'use client';
import { useState } from 'react';
import { rupeesToPaise } from '@mahisys/domain';
import { Button, Modal, formatMoney, formatQty } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', columnGap: 10 } as const;
const num = (v: string | number | null | undefined) => Number(v) || 0;

export interface ChallanLine { id: string; item_id: string; qty_sent: string; qty_received: string; process_loss: string; scrap_returned: string }
export interface ChallanDoc { id: string; doc_no: string; vendor_id: string; process: string; status: string; rate_per_unit_paise: string; lines?: ChallanLine[] }

/** Quantity still at the vendor on a challan line. */
export const pendingQty = (l: ChallanLine) => Math.max(0, num(l.qty_sent) - num(l.qty_received) - num(l.process_loss) - num(l.scrap_returned));

function paiseOf(s: string): bigint | null {
  const t = s.replace(/,/g, '').trim();
  if (!t) return 0n;
  try {
    const p = rupeesToPaise(t);
    return p >= 0n ? p : null;
  } catch {
    return null;
  }
}

interface Lot { id: string; lot_no: string; heat_no: string | null; qty: number }

function LotSelect({ id, itemId, warehouseId, value, onChange }: { id: string; itemId: string; warehouseId: string | null; value: string; onChange: (v: string, qty?: number) => void }) {
  const lots = useApi<Lot[]>(itemId && warehouseId ? `/stores/stock/${itemId}/lots` : null, { warehouse_id: warehouseId });
  const rows = lots.data ?? [];
  return <Select id={id} value={value} onChange={(v) => onChange(v, rows.find((l) => l.id === v)?.qty)} options={rows.map((l) => ({ value: l.id, label: `${l.lot_no}${l.heat_no ? ` · heat ${l.heat_no}` : ''} · ${formatQty(l.qty)} in stores` }))} placeholder={rows.length ? 'No lot (no stock movement)' : 'No stock in stores'} />;
}

/* ───────── New job-work challan ───────── */
interface NLine { item_id: string; qty: string; lot_id: string }

export function NewChallan({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated?: (id: string) => void }) {
  const vendors = useLookup('vendor');
  const items = useLookup('item');
  const warehouses = useLookup('warehouse');
  const plantId = usePlantId();
  const stores = warehouses.rows.find((w) => w.kind === 'stores' && (!plantId || w.plant_id === plantId))?.id ?? null;
  const [f, setF] = useState({ vendor_id: '', process: '', rate: '', expected_days: '7', goods_kind: 'inputs', doc_date: istToday() });
  const [lines, setLines] = useState<NLine[]>([{ item_id: '', qty: '', lot_id: '' }]);
  const set = (i: number, patch: Partial<NLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const rate = paiseOf(f.rate);
  const ok = !!plantId && !!f.vendor_id && !!f.process.trim() && rate !== null && Number.isInteger(Number(f.expected_days)) && Number(f.expected_days) > 0 && lines.every((l) => l.item_id && num(l.qty) > 0);
  const save = useAction<void, { id: string; doc_no: string }>(() => '/jobwork/challans', {
    body: () => ({ plant_id: plantId, vendor_id: f.vendor_id, process: f.process.trim(), rate_per_unit_paise: rate ? rate.toString() : undefined, expected_days: Number(f.expected_days), doc_date: f.doc_date, goods_kind: f.goods_kind, lines: lines.map((l) => ({ item_id: l.item_id, qty: num(l.qty), lot_id: l.lot_id || undefined })) }),
    invalidate: ['/jobwork'],
    success: (r) => `Challan ${r.doc_no} saved as draft. Send it when the material leaves the gate.`,
  });
  return (
    <Modal open={open} title="New job-work challan" onClose={onClose} actions={<Button variant="primary" disabled={!ok || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => { onCreated?.(r.id); onClose(); } })}>Save challan</Button>}>
      <Field label="Vendor" id="jc-v"><Select id="jc-v" value={f.vendor_id} onChange={(v) => setF({ ...f, vendor_id: v })} options={vendors.rows.map((v) => ({ value: v.id, label: v.name }))} /></Field>
      <div style={grid}>
        <Field label="Process" id="jc-p"><input id="jc-p" className="inp" value={f.process} onChange={(e) => setF({ ...f, process: e.target.value })} placeholder="Zinc plating" /></Field>
        <Field label="Rate ₹ per unit" id="jc-r"><input id="jc-r" className="inp" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="0.00" /></Field>
      </div>
      <div style={grid}>
        <Field label="Challan date" id="jc-d"><input id="jc-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
        <Field label="Due back in (days)" id="jc-e"><input id="jc-e" className="inp" inputMode="numeric" value={f.expected_days} onChange={(e) => setF({ ...f, expected_days: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Goods sent are" id="jc-k"><Select id="jc-k" value={f.goods_kind} onChange={(v) => setF({ ...f, goods_kind: v || 'inputs' })} options={[{ value: 'inputs', label: 'Inputs (1-year limit)' }, { value: 'capital_goods', label: 'Capital goods (3-year limit)' }]} /></Field>
      </div>
      {lines.map((l, i) => (
        <div key={i} style={{ paddingTop: 8, borderTop: '1px solid #EEF1F8' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Line {i + 1}</b>
            {lines.length > 1 && <button className="link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}
          </div>
          <Field label="Item" id={`jc-i-${i}`}><Select id={`jc-i-${i}`} value={l.item_id} onChange={(v) => set(i, { item_id: v, lot_id: '' })} options={items.rows.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))} /></Field>
          <div style={grid}>
            <Field label={`Qty${l.item_id ? ` (${String(items.map.get(l.item_id)?.uom ?? '')})` : ''}`} id={`jc-q-${i}`}><input id={`jc-q-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field>
            <Field label="Lot from stores" id={`jc-l-${i}`}><LotSelect id={`jc-l-${i}`} itemId={l.item_id} warehouseId={stores} value={l.lot_id} onChange={(v, q) => set(i, { lot_id: v, qty: l.qty || (q ? String(q) : '') })} /></Field>
          </div>
        </div>
      ))}
      <Button small onClick={() => setLines([...lines, { item_id: '', qty: '', lot_id: '' }])}>+ Add line</Button>
      <div className="note" style={{ marginTop: 10 }}>Pick a lot to move stock out of stores to the vendor when the challan is sent. Without a lot, only the challan is tracked.</div>
    </Modal>
  );
}

/* ───────── Material back from the vendor ───────── */
export function RecordReceipt({ challan, onClose }: { challan: ChallanDoc | null; onClose: () => void }) {
  const items = useLookup('item');
  const open = (challan?.lines ?? []).filter((l) => pendingQty(l) > 0);
  const [lineId, setLineId] = useState(open[0]?.id ?? '');
  const [f, setF] = useState({ doc_date: istToday(), good: '', rejected: '', scrap: '' });
  const line = open.find((l) => l.id === lineId);
  const pend = line ? pendingQty(line) : 0;
  const total = num(f.good) + num(f.rejected) + num(f.scrap);
  const valid = [f.good, f.rejected, f.scrap].every((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0));
  const ok = !!line && valid && total > 0 && total <= pend + 1e-6;
  const go = useAction<void>(() => '/jobwork/receipts', {
    body: () => ({ challan_line_id: lineId, doc_date: f.doc_date, qty_received: num(f.good), process_loss: num(f.rejected) || undefined, scrap_returned: num(f.scrap) || undefined }),
    invalidate: ['/jobwork', '/stores'],
    success: 'Receipt recorded. The challan balance is updated.',
  });
  if (!challan) return null;
  const uom = line ? String(items.map.get(line.item_id)?.uom ?? '') : '';
  return (
    <Modal open title={`Material back · ${challan.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={!ok || go.isPending} onClick={() => go.mutate(undefined, { onSuccess: onClose })}>Save receipt</Button>}>
      {open.length === 0 ? (
        <div className="note">Everything sent on this challan is accounted for.</div>
      ) : (
        <>
          <div style={grid}>
            {open.length > 1 && <Field label="Item" id="jr-l"><Select id="jr-l" value={lineId} onChange={setLineId} options={open.map((l) => ({ value: l.id, label: items.name(l.item_id) }))} /></Field>}
            <Field label="Received on" id="jr-d"><input id="jr-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
          </div>
          {line && <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`${items.name(line.item_id)}: ${formatQty(pend, uom)} still at the vendor`}</div>}
          <div style={grid}>
            <Field label="Good qty back" id="jr-g"><input id="jr-g" className="inp" inputMode="decimal" value={f.good} onChange={(e) => setF({ ...f, good: e.target.value })} /></Field>
            <Field label="Rejected / lost" id="jr-r"><input id="jr-r" className="inp" inputMode="decimal" value={f.rejected} onChange={(e) => setF({ ...f, rejected: e.target.value })} placeholder="0" /></Field>
            <Field label="Scrap returned" id="jr-s"><input id="jr-s" className="inp" inputMode="decimal" value={f.scrap} onChange={(e) => setF({ ...f, scrap: e.target.value })} placeholder="0" /></Field>
          </div>
          {total > pend + 1e-6 && <div className="note pr">That is more than the {formatQty(pend, uom)} still at the vendor.</div>}
          <div className="note" style={{ marginTop: 8 }}>Rejected or lost quantity is written off as process loss at the vendor.</div>
        </>
      )}
    </Modal>
  );
}

/* ───────── Job-work bill ───────── */
export function JobworkBill({ challan, onClose }: { challan: ChallanDoc | null; onClose: () => void }) {
  const received = (challan?.lines ?? []).reduce((s, l) => s + num(l.qty_received), 0);
  const [f, setF] = useState({ vendor_invoice_no: '', doc_date: istToday(), qty: received ? String(received) : '' });
  const rate = BigInt(challan?.rate_per_unit_paise ?? 0);
  const q = num(f.qty);
  const ok = !!f.vendor_invoice_no.trim() && q > 0 && q <= received + 1e-6 && rate > 0n;
  const go = useAction<void, { doc_no: string }>(() => '/jobwork/bills', {
    body: () => ({ challan_id: challan!.id, vendor_invoice_no: f.vendor_invoice_no.trim(), doc_date: f.doc_date, qty: q }),
    invalidate: ['/jobwork', '/purchase', '/accounts', '/finance'],
    success: (r) => `Job-work bill ${r.doc_no} booked. It is in payables and the job cost.`,
  });
  if (!challan) return null;
  return (
    <Modal open title={`Job-work bill · ${challan.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={!ok || go.isPending} onClick={() => go.mutate(undefined, { onSuccess: onClose })}>Book bill</Button>}>
      <div style={grid}>
        <Field label="Vendor invoice no." id="jb-n"><input id="jb-n" className="inp" value={f.vendor_invoice_no} onChange={(e) => setF({ ...f, vendor_invoice_no: e.target.value })} /></Field>
        <Field label="Invoice date" id="jb-d"><input id="jb-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
        <Field label="Qty billed" id="jb-q"><input id="jb-q" className="inp" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
      </div>
      <div>{`Rate ${formatMoney(rate, { decimals: 2 })} per unit (from the challan) · value ${formatMoney((rate * BigInt(Math.round(q * 1000))) / 1000n, { decimals: 2 })} + GST`}</div>
      {rate === 0n && <div className="note pr" style={{ marginTop: 8 }}>This challan has no job-work rate, so it cannot be billed here.</div>}
      {q > received + 1e-6 && <div className="note pr" style={{ marginTop: 8 }}>{`Only ${formatQty(received)} has come back on this challan.`}</div>}
    </Modal>
  );
}
