'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Modal, unitLabel } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { addDaysStr, istToday, useAction, useLookup, usePlantId } from '@/lib/hooks';
import { Cell, Fields } from './shared';

interface Line { item_id: string; qty: string }

/** Raise a purchase indent by hand: items and quantities; approval and rate-contract POs follow automatically. */
export function NewIndent({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const plantId = usePlantId();
  const items = useLookup('item');
  const [requiredBy, setRequiredBy] = useState(addDaysStr(istToday(), 7));
  const [lines, setLines] = useState<Line[]>([{ item_id: '', qty: '' }]);
  const used = lines.filter((l) => l.item_id && Number(l.qty) > 0);
  const bad = lines.some((l) => (l.item_id || l.qty) && !(l.item_id && Number(l.qty) > 0));
  const save = useAction<void, { id: string; doc_no: string; status: string }>(() => '/purchase/indents', {
    body: () => ({ plant_id: plantId, doc_date: istToday(), required_by: requiredBy || undefined, lines: used.map((l) => ({ item_id: l.item_id, qty: Number(l.qty) })) }),
    invalidate: ['/purchase'],
    success: (r) => (r.status === 'pending_approval' ? `Indent ${r.doc_no} raised. It is waiting for approval.` : r.status === 'ordered' ? `Indent ${r.doc_no} raised and ordered on the rate contract.` : `Indent ${r.doc_no} raised and approved.`),
  });
  const set = (i: number, p: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const buyable = items.rows.filter((i) => i.make_or_buy !== 'make').map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }));
  return (
    <Modal
      open={open}
      title="New purchase indent"
      onClose={onClose}
      actions={
        <Button variant="primary" disabled={!plantId || !used.length || bad || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => { onClose(); setLines([{ item_id: '', qty: '' }]); router.push(`/purchase/indents/${r.id}`); } })}>
          {save.isPending ? 'Saving…' : 'Raise indent'}
        </Button>
      }
    >
      <Field label="Needed by" id="in-rb"><input id="in-rb" className="inp" type="date" value={requiredBy} onChange={(e) => setRequiredBy(e.target.value)} /></Field>
      {lines.map((l, i) => (
        <Fields key={i}>
          <Cell w={200}><Field label={`Item ${i + 1}`} id={`in-i-${i}`}><Select id={`in-i-${i}`} value={l.item_id} onChange={(v) => set(i, { item_id: v })} options={buyable} /></Field></Cell>
          <Cell w={90}><Field label={`Qty${l.item_id ? ` (${unitLabel(String(items.map.get(l.item_id)?.uom ?? ''))})` : ''}`} id={`in-q-${i}`}><input id={`in-q-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field></Cell>
        </Fields>
      ))}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Button small onClick={() => setLines([...lines, { item_id: '', qty: '' }])}>Add another item</Button>
        {lines.length > 1 && <Button small onClick={() => setLines(lines.slice(0, -1))}>Remove last</Button>}
      </div>
      <div className="note pb" style={{ marginTop: 12 }}>The estimated value comes from the rate contract or the last purchase rate. Items on a rate contract are ordered automatically once approved.</div>
    </Modal>
  );
}
