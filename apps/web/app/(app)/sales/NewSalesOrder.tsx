'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { rupeesToPaise } from '@mahisys/domain';
import { Button, ListItem, Modal, formatMoney, humanize, useToast } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { post } from '@/lib/api';
import { addDaysStr, can, istToday, useLookup, useMe, usePlantId } from '@/lib/hooks';

interface CustomerPo { id: string; po_no: string; status: string; comparison: { field: string; message: string }[] }
interface Line { item_id: string; qty: string; rate: string; gst: string; delivery: string }

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', columnGap: 10 } as const;

/** Paise for a rupee amount typed by a user, or null when it is not a valid positive amount. */
export function ratePaise(s: string): bigint | null {
  try {
    const p = rupeesToPaise(s.replace(/,/g, '').trim());
    return p > 0n ? p : null;
  } catch {
    return null;
  }
}

/**
 * Sales order for a customer PO that came without a quotation (repeat orders, schedules):
 * capture the PO, then make the sales order from it in the same step.
 */
export function NewSalesOrder({ open, onClose }: { open: boolean; onClose: () => void }) {
  const customers = useLookup('customer');
  const items = useLookup('item');
  const plantId = usePlantId();
  const router = useRouter();
  const toast = useToast();
  const qc = useQueryClient();
  const me = useMe();
  const blank = (): Line => ({ item_id: '', qty: '', rate: '', gst: '18', delivery: addDaysStr(istToday(), 30) });
  const [f, setF] = useState({ customer_id: '', po_no: '', po_date: istToday(), terms: '' });
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [busy, setBusy] = useState(false);
  const [po, setPo] = useState<CustomerPo | null>(null);
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const ok = !!plantId && !!f.customer_id && !!f.po_no.trim() && !!f.po_date && lines.length > 0 && lines.every((l) => l.item_id && Number(l.qty) > 0 && ratePaise(l.rate) !== null && l.gst !== '' && Number(l.gst) >= 0 && l.delivery);
  const total = lines.reduce((s, l) => s + (Number(l.qty) > 0 && ratePaise(l.rate) ? (ratePaise(l.rate)! * BigInt(Math.round(Number(l.qty) * 1000))) / 1000n : 0n), 0n);

  async function makeOrder(poId: string, override = false) {
    const so = await post<{ id: string; doc_no: string; status: string }>(`/sales/customer-pos/${poId}/order`, { plant_id: plantId, override_mismatch: override });
    qc.invalidateQueries({ predicate: (x) => typeof x.queryKey[0] === 'string' && (x.queryKey[0] as string).startsWith('/sales') });
    toast(so.status === 'credit_hold' ? `Sales order ${so.doc_no} made, but it is on credit hold until Accounts approves.` : `Sales order ${so.doc_no} accepted.`, so.status === 'credit_hold' ? 'info' : 'ok');
    onClose();
    router.push(`/sales/orders/${so.id}`);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast((err as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  const save = () =>
    run(async () => {
      // A retry after the order step failed reuses the PO already captured.
      const row =
        po ??
        (await post<CustomerPo>('/sales/customer-pos', {
          customer_id: f.customer_id,
          po_no: f.po_no.trim(),
          po_date: f.po_date,
          payment_terms: f.terms.trim() || undefined,
          lines: lines.map((l) => ({ item_id: l.item_id, qty: Number(l.qty), rate_paise: ratePaise(l.rate)!.toString(), gst_percent: Number(l.gst), delivery_date: l.delivery })),
        }));
      setPo(row);
      if (row.status !== 'mismatch') await makeOrder(row.id);
    });

  if (po && po.status === 'mismatch') {
    const approver = can(me.data, 'sales_order', 'approve');
    return (
      <Modal open={open} title={`Customer PO ${po.po_no} needs a check`} onClose={onClose} actions={<Button variant="primary" disabled={!approver || busy} onClick={() => run(() => makeOrder(po.id, true))}>{busy ? 'Saving…' : 'Accept the PO and make the order'}</Button>}>
        {po.comparison.map((c, i) => <ListItem key={i} title={c.message} subtitle={humanize(c.field)} />)}
        {!approver && <div className="note" style={{ marginTop: 10 }}>Only someone who can approve sales orders can accept this PO.</div>}
      </Modal>
    );
  }

  return (
    <Modal open={open} title="New sales order (customer PO without a quotation)" onClose={onClose} actions={<Button variant="primary" disabled={!ok || busy} onClick={save}>{busy ? 'Saving…' : po ? 'Make sales order' : 'Save PO and make sales order'}</Button>}>
      <div className="note" style={{ marginBottom: 10 }}>For repeat orders and schedules that come straight as a PO. If you quoted first, record the PO on the quotation instead.</div>
      <Field label="Customer" id="so-c">
        <Select id="so-c" value={f.customer_id} onChange={(v) => setF({ ...f, customer_id: v, terms: f.terms || (customers.map.get(v)?.credit_days ? `${customers.map.get(v)!.credit_days} days` : '') })} options={customers.rows.map((c) => ({ value: c.id, label: c.name }))} />
      </Field>
      <div style={grid}>
        <Field label="Customer PO no." id="so-po"><input id="so-po" className="inp" value={f.po_no} onChange={(e) => setF({ ...f, po_no: e.target.value })} /></Field>
        <Field label="PO date" id="so-pd"><input id="so-pd" className="inp" type="date" value={f.po_date} onChange={(e) => setF({ ...f, po_date: e.target.value })} /></Field>
        <Field label="Payment terms" id="so-t"><input id="so-t" className="inp" value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} placeholder="30 days" /></Field>
      </div>
      {lines.map((l, i) => (
        <div key={i} style={{ marginTop: 6, paddingTop: 8, borderTop: '1px solid #EEF1F8' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Line {i + 1}</b>
            {lines.length > 1 && <button className="link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}
          </div>
          <Field label="Item" id={`so-i-${i}`}>
            <Select id={`so-i-${i}`} value={l.item_id} onChange={(v) => set(i, { item_id: v, gst: items.map.get(v)?.gst_percent !== undefined ? String(Number(items.map.get(v)!.gst_percent)) : l.gst })} options={[...items.rows].sort((a, b) => Number(b.type === 'finished') - Number(a.type === 'finished')).map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))} />
          </Field>
          <div style={grid}>
            <Field label={`Qty${l.item_id ? ` (${String(items.map.get(l.item_id)?.uom ?? '')})` : ''}`} id={`so-q-${i}`}><input id={`so-q-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field>
            <Field label="Rate ₹" id={`so-r-${i}`}><input id={`so-r-${i}`} className="inp" inputMode="decimal" value={l.rate} onChange={(e) => set(i, { rate: e.target.value })} placeholder="0.00" /></Field>
            <Field label="GST %" id={`so-g-${i}`}><input id={`so-g-${i}`} className="inp" inputMode="decimal" value={l.gst} onChange={(e) => set(i, { gst: e.target.value })} /></Field>
            <Field label="Delivery" id={`so-d-${i}`}><input id={`so-d-${i}`} className="inp" type="date" value={l.delivery} onChange={(e) => set(i, { delivery: e.target.value })} /></Field>
          </div>
        </div>
      ))}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Button small onClick={() => setLines([...lines, { ...blank(), delivery: lines[lines.length - 1]?.delivery ?? blank().delivery }])}>+ Add line</Button>
        <span>Order value <b>{formatMoney(total)}</b> + GST</span>
      </div>
    </Modal>
  );
}
