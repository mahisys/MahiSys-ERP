'use client';
/** Place a job card on a machine at a date and time: the schedule board without drag (phones, unscheduled jobs). */
import { useState } from 'react';
import { Button, Modal } from '@mahisys/ui';
import { istStartOfDay } from '@mahisys/domain';
import { Field, Select } from '@/components/Field';
import { istToday, useAction } from '@/lib/hooks';
import type { JobCard, Machine } from '@/lib/types';

const half = { flex: '1 1 150px', minWidth: 0 } as const;

export function PlaceJob({ open, onClose, cards, machines }: { open: boolean; onClose: () => void; cards: JobCard[]; machines: Machine[] }) {
  const [f, setF] = useState({ job_card_id: '', machine_id: '', day: istToday(), time: '08:00' });
  const card = cards.find((c) => c.id === f.job_card_id);
  const save = useAction<void>(() => '/planning/schedule', {
    body: () => {
      const [h, m] = f.time.split(':').map(Number);
      return { job_card_id: f.job_card_id, machine_id: f.machine_id, start_at: new Date(istStartOfDay(f.day).getTime() + (h * 60 + m) * 60_000).toISOString() };
    },
    invalidate: ['/planning', '/production'],
    success: 'Job placed on the board. Promised dates were recalculated.',
  });
  const open_ = cards.filter((c) => !c.is_outside && c.status !== 'completed');
  return (
    <Modal
      open={open}
      title="Place a job on a machine"
      onClose={onClose}
      actions={
        <Button variant="primary" disabled={!f.job_card_id || !f.machine_id || !f.day || !/^\d{2}:\d{2}$/.test(f.time) || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
          {save.isPending ? 'Placing…' : 'Place job'}
        </Button>
      }
    >
      <Field label="Job card" id="pj-jc">
        <Select
          id="pj-jc"
          value={f.job_card_id}
          onChange={(v) => setF({ ...f, job_card_id: v, machine_id: f.machine_id || cards.find((c) => c.id === v)?.machine_id || '' })}
          options={open_.map((c) => ({ value: c.id, label: `${c.work_order?.doc_no ?? c.doc_no} · Op ${c.seq} ${c.operation_name}${c.planned_start ? '' : ' (not on board)'}` }))}
          placeholder={open_.length ? 'Choose a job…' : 'No open job cards'}
        />
      </Field>
      <Field label="Machine" id="pj-m">
        <Select id="pj-m" value={f.machine_id} onChange={(v) => setF({ ...f, machine_id: v })} options={machines.map((m) => ({ value: m.id, label: `${m.code} · ${m.name}${m.status === 'down' ? ' (down)' : ''}` }))} />
      </Field>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={half}><Field label="Start day" id="pj-d"><input id="pj-d" className="inp" type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></Field></div>
        <div style={half}><Field label="Start time" id="pj-t"><input id="pj-t" className="inp" type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field></div>
      </div>
      {card && <div className="sub" style={{ marginTop: 0 }}>{`Setup ${Number(card.setup_minutes)} min, ${Number(card.cycle_minutes)} min per piece for ${Number(card.planned_qty)} pieces. The end time is worked out from the machine's shifts.`}</div>}
    </Modal>
  );
}
