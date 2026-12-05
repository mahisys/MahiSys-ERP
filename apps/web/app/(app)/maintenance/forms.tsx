'use client';
/** Close a breakdown ticket with the cause found and the spares used. */
import { useState } from 'react';
import { Button, Modal } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { useAction, useLookup } from '@/lib/hooks';

export function CloseBreakdown({ ticket, onClose }: { ticket: { id: string; doc_no: string; symptom: string } | null; onClose: () => void }) {
  const items = useLookup('item');
  const [cause, setCause] = useState('');
  const [spares, setSpares] = useState<{ item_id: string; qty: string }[]>([]);
  const used = spares.filter((s) => s.item_id && Number(s.qty) > 0);
  const save = useAction<void>(() => `/maintenance/breakdowns/${ticket!.id}/close`, {
    body: () => ({ cause: cause.trim(), spares: used.length ? used.map((s) => ({ item_id: s.item_id, qty: Number(s.qty) })) : undefined }),
    invalidate: ['/maintenance', '/home', '/dashboard', '/production'],
    success: 'Breakdown closed. Machine is back on the plan.',
  });
  if (!ticket) return null;
  const badLine = spares.some((s) => (s.item_id && !(Number(s.qty) > 0)) || (!s.item_id && s.qty));
  return (
    <Modal
      open
      title={`Close ${ticket.doc_no}`}
      onClose={onClose}
      actions={<Button variant="primary" disabled={cause.trim().length < 3 || badLine || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>{save.isPending ? 'Closing…' : 'Close ticket'}</Button>}
    >
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`Reported: “${ticket.symptom}”`}</div>
      <Field label="Cause found" id="cb-c"><input id="cb-c" className="inp" value={cause} onChange={(e) => setCause(e.target.value)} placeholder="For example: coolant pump motor winding burnt" /></Field>
      <div className="lbl">Spares used (optional)</div>
      {spares.map((s, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <div style={{ flex: '3 1 180px', minWidth: 0 }}>
            <Select id={`cb-i-${i}`} value={s.item_id} onChange={(v) => setSpares(spares.map((x, j) => (j === i ? { ...x, item_id: v } : x)))} options={items.rows.map((it) => ({ value: it.id, label: `${it.code} · ${it.name}` }))} placeholder="Choose a spare…" />
          </div>
          <input className="inp" style={{ flex: '1 1 70px', minWidth: 0 }} inputMode="decimal" aria-label={`Quantity of spare ${i + 1}`} placeholder="Qty" value={s.qty} onChange={(e) => setSpares(spares.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
          <Button small onClick={() => setSpares(spares.filter((_, j) => j !== i))} aria-label={`Remove spare ${i + 1}`}>Remove</Button>
        </div>
      ))}
      <button type="button" className="link" style={{ fontSize: 13.5 }} onClick={() => setSpares([...spares, { item_id: '', qty: '' }])}>+ Add a spare</button>
      {badLine && <div className="err" role="alert" style={{ marginTop: 8 }}>Choose the spare and enter a quantity on every row, or remove the row.</div>}
    </Modal>
  );
}
