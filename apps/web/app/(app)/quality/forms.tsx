'use client';
/** Quality write screens: log a complaint, record containment, instrument calibration. */
import { useState } from 'react';
import { Button, Card, CardTitle, EmptyState, Modal, Pill, Table, formatDate } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { addDaysStr, can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';

const half = { flex: '1 1 150px', minWidth: 0 } as const;

export function ComplaintModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const customers = useLookup('customer');
  const items = useLookup('item');
  const empty = { customer_id: '', item_id: '', description: '', doc_date: istToday() };
  const [f, setF] = useState(empty);
  const save = useAction<void, { doc_no: string }>(() => '/quality/complaints', {
    body: () => ({ customer_id: f.customer_id, item_id: f.item_id || undefined, description: f.description.trim(), doc_date: f.doc_date }),
    invalidate: ['/quality'],
    success: (r) => `Complaint ${r.doc_no} logged. Quality has a task to contain it within 24 hours.`,
  });
  const ok = f.customer_id && f.description.trim().length >= 5 && f.doc_date;
  return (
    <Modal
      open={open}
      title="Log a customer complaint"
      onClose={onClose}
      actions={
        <Button variant="primary" disabled={!ok || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setF(empty); onClose(); } })}>
          {save.isPending ? 'Saving…' : 'Log complaint'}
        </Button>
      }
    >
      <Field label="Customer" id="cp-c"><Select id="cp-c" value={f.customer_id} onChange={(v) => setF({ ...f, customer_id: v })} options={customers.rows.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} /></Field>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '2 1 200px', minWidth: 0 }}><Field label="Item (optional)" id="cp-i"><Select id="cp-i" value={f.item_id} onChange={(v) => setF({ ...f, item_id: v })} options={items.rows.filter((i) => i.make_or_buy !== 'buy').map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }))} placeholder="Not known" /></Field></div>
        <div style={half}><Field label="Received on" id="cp-d"><input id="cp-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field></div>
      </div>
      <Field label="What the customer reported" id="cp-x">
        <textarea id="cp-x" className="inp" rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="For example: 2 flanges with burr on bolt holes, invoice of 12 Nov" />
      </Field>
    </Modal>
  );
}

export function ContainModal({ complaint, onClose }: { complaint: { id: string; doc_no: string; description: string } | null; onClose: () => void }) {
  const [action, setAction] = useState('');
  const save = useAction<void>(() => `/quality/complaints/${complaint!.id}/contain`, {
    body: () => ({ action: action.trim() }),
    invalidate: ['/quality', '/home'],
    success: 'Containment recorded. Next, open a CAPA with the root cause.',
  });
  if (!complaint) return null;
  return (
    <Modal
      open
      title={`Contain ${complaint.doc_no}`}
      onClose={onClose}
      actions={<Button variant="primary" disabled={action.trim().length < 3 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setAction(''); onClose(); } })}>Save containment</Button>}
    >
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{complaint.description}</div>
      <Field label="What was done to stop more bad parts reaching the customer" id="ct-a">
        <textarea id="ct-a" className="inp" rows={4} value={action} onChange={(e) => setAction(e.target.value)} placeholder="For example: stock at customer and in FG sorted, 0 more found" />
      </Field>
    </Modal>
  );
}

interface Instrument { id: string; code: string; name: string; calibration_due: string; status: string }

function CalibrationModal({ ins, onClose }: { ins: Instrument | null; onClose: () => void }) {
  const today = istToday();
  const [f, setF] = useState({ calibrated_on: today, next_due: addDaysStr(today, 365), result: 'pass' });
  const save = useAction<void>(() => `/quality/instruments/${ins!.id}/calibrations`, {
    body: () => f,
    invalidate: ['/quality/instruments'],
    success: f.result === 'pass' ? 'Calibration saved. Next due date updated.' : 'Calibration failed. The instrument is out of use until it passes.',
  });
  if (!ins) return null;
  const dateOk = f.calibrated_on && f.next_due && f.next_due > f.calibrated_on;
  return (
    <Modal
      open
      title={`Calibration · ${ins.code}`}
      onClose={onClose}
      actions={<Button variant="primary" disabled={!dateOk || f.calibrated_on > today || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Save calibration</Button>}
    >
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`${ins.name} · due ${formatDate(ins.calibration_due)}`}</div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={half}><Field label="Calibrated on" id="cl-on"><input id="cl-on" className="inp" type="date" max={today} value={f.calibrated_on} onChange={(e) => setF({ ...f, calibrated_on: e.target.value })} /></Field></div>
        <div style={half}><Field label="Next due" id="cl-nd"><input id="cl-nd" className="inp" type="date" value={f.next_due} onChange={(e) => setF({ ...f, next_due: e.target.value })} /></Field></div>
      </div>
      <Field label="Result" id="cl-r"><Select id="cl-r" value={f.result} onChange={(v) => setF({ ...f, result: v || 'pass' })} options={[{ value: 'pass', label: 'Passed' }, { value: 'fail', label: 'Failed (take out of use)' }]} /></Field>
      {!dateOk && <div className="err" role="alert">Next due date must be after the calibration date.</div>}
    </Modal>
  );
}

export function InstrumentsCard() {
  const me = useMe();
  const list = useApi<Instrument[]>('/quality/instruments');
  const [sel, setSel] = useState<Instrument | null>(null);
  const today = istToday();
  const soon = addDaysStr(today, 30);
  const canEdit = can(me.data, 'instrument', 'edit');
  return (
    <Card flex={3} style={{ minWidth: 0 }}>
      <CardTitle>Gauges and instruments</CardTitle>
      <div className="stack-sm">
        <Table
          rowKey={(i) => i.id}
          rows={list.data ?? []}
          empty={<EmptyState title={list.isLoading ? 'Loading…' : 'No instruments'} />}
          columns={[
            { key: 'c', header: 'Code', render: (i) => <b>{i.code}</b> },
            { key: 'n', header: 'Instrument', render: (i) => i.name },
            { key: 'd', header: 'Calibration due', render: (i) => formatDate(i.calibration_due) },
            { key: 's', header: 'Status', render: (i) => (i.status !== 'active' ? <Pill tone="r">Out of use</Pill> : i.calibration_due.slice(0, 10) < today ? <Pill tone="r">Overdue</Pill> : i.calibration_due.slice(0, 10) <= soon ? <Pill tone="a">Due soon</Pill> : <Pill tone="g">In calibration</Pill>) },
            { key: 'a', header: '', render: (i) => (canEdit ? <Button small variant="primary" onClick={() => setSel(i)}>Record calibration</Button> : null) },
          ]}
        />
      </div>
      <CalibrationModal key={sel?.id ?? 'none'} ins={sel} onClose={() => setSel(null)} />
    </Card>
  );
}
