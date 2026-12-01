'use client';
/**
 * Role home list (SPEC §4.4): overdue, due today, awaiting my approval, raised by me,
 * each task with its one-tap actions (POST /tasks/:id/{action}).
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button, Card, CardTitle, EmptyState, Modal, Pill, formatMoney, formatDayMonth, formatTime, formatDate, humanize } from '@mahisys/ui';
import { useAction, useUsers } from '@/lib/hooks';
import { entityHref, entityTag } from '@/lib/links';
import type { HomeLists, Task } from '@/lib/types';

const ACTION_LABEL: Record<string, string> = { approve: 'Approve', reject: 'Reject', acknowledge: 'Acknowledge', done: 'Mark done' };

function dueText(t: Task, now: Date): string {
  const due = new Date(t.due_at);
  const sameDay = formatDate(due) === formatDate(now);
  return `${due < now ? 'Was due' : 'Due'} ${sameDay ? formatTime(due) : `${formatDayMonth(due)} ${formatTime(due)}`}`;
}

export function TaskRow({ task, now, isOwner }: { task: Task; now: Date; isOwner?: boolean }) {
  const [resched, setResched] = useState(false);
  const [when, setWhen] = useState('');
  const [reason, setReason] = useState('');
  const [reassign, setReassign] = useState(false);
  const [anyone, setAnyone] = useState(false);
  const [who, setWho] = useState('');
  const [note, setNote] = useState('');
  const people = useUsers(anyone ? null : task.owner_role, reassign);
  const act = useAction<{ action: string; body?: Record<string, unknown> }>((b) => `/tasks/${task.id}/${b.action}`, {
    body: (b) => b.body ?? {},
    invalidate: ['/home', '/dashboard', '/tasks'],
    success: 'Done',
  });
  const href = entityHref(task.entity_type, task.entity_id);
  const overdue = new Date(task.due_at) < now;
  const actions = [...new Set([...(task.actions ?? []), ...(task.status === 'open' ? ['acknowledge'] : [])])].filter((a) => ACTION_LABEL[a]);

  return (
    <div className="li" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <b>{href ? <Link href={href}>{task.title}</Link> : task.title}</b>
        <small>
          {dueText(task, now)} · {humanize(task.owner_role)}
          {task.escalation_level > 0 ? ` · escalated L${task.escalation_level}` : ''}
          {isOwner && task.impact_amount_paise ? ` · impact ${formatMoney(task.impact_amount_paise, { compact: true })}` : ''}
          {isOwner && task.impact_date ? ` · delivery ${formatDayMonth(task.impact_date)}` : ''}
        </small>
      </div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {task.priority === 'critical' ? <Pill tone="r">Critical</Pill> : overdue ? <Pill tone="r">Overdue</Pill> : <Pill tone={task.status === 'acknowledged' ? 'g' : 'b'}>{task.status === 'acknowledged' ? 'Acknowledged' : entityTag(task.entity_type)}</Pill>}
        {actions.map((a) => (
          <Button key={a} small variant={a === 'approve' ? 'primary' : 'default'} disabled={act.isPending} onClick={() => act.mutate({ action: a })}>
            {ACTION_LABEL[a]}
          </Button>
        ))}
        <Button small onClick={() => setResched(true)}>
          Reschedule
        </Button>
        <Button small onClick={() => { setWho(task.backup_user_id && task.backup_user_id !== task.owner_user_id ? task.backup_user_id : ''); setReassign(true); }}>
          Reassign
        </Button>
      </div>
      <Modal
        open={resched}
        title="Reschedule with a reason"
        onClose={() => setResched(false)}
        actions={
          <Button
            variant="primary"
            disabled={!when || reason.trim().length < 3 || act.isPending}
            onClick={() => act.mutate({ action: 'reschedule', body: { due_at: new Date(when).toISOString(), reason } }, { onSuccess: () => setResched(false) })}
          >
            Save new time
          </Button>
        }
      >
        <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{task.title}</div>
        <label className="lbl" htmlFor={`due-${task.id}`}>New due time</label>
        <input id={`due-${task.id}`} className="inp" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ marginBottom: 12 }} />
        <label className="lbl" htmlFor={`why-${task.id}`}>Reason</label>
        <input id={`why-${task.id}`} className="inp" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: material arrives tomorrow" />
      </Modal>
      <Modal
        open={reassign}
        title="Reassign to a person"
        onClose={() => setReassign(false)}
        actions={
          <Button variant="primary" disabled={!who || act.isPending} onClick={() => act.mutate({ action: 'reassign', body: { user_id: who, note: note || undefined } }, { onSuccess: () => setReassign(false) })}>
            Reassign
          </Button>
        }
      >
        <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{task.title}</div>
        <label className="lbl" htmlFor={`who-${task.id}`}>{anyone ? 'Person' : `Person with the ${humanize(task.owner_role).toLowerCase()} role`}</label>
        <select id={`who-${task.id}`} className="inp" value={who} onChange={(e) => setWho(e.target.value)} style={{ marginBottom: 8 }}>
          <option value="">{people.isLoading ? 'Loading…' : 'Choose…'}</option>
          {(people.data ?? []).filter((u) => u.id !== task.owner_user_id).map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}{u.id === task.backup_user_id ? ' (backup)' : ''} · {u.roles.map(humanize).join(', ')}
            </option>
          ))}
        </select>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44, fontSize: 13.5 }}>
          <input type="checkbox" checked={anyone} onChange={(e) => setAnyone(e.target.checked)} /> Show people in every role
        </label>
        <label className="lbl" htmlFor={`note-${task.id}`}>Note (optional)</label>
        <input id={`note-${task.id}`} className="inp" value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
    </div>
  );
}

const SECTIONS: { key: keyof Omit<HomeLists, 'now'>; title: string; empty: string }[] = [
  { key: 'overdue', title: 'Overdue', empty: 'Nothing overdue.' },
  { key: 'dueToday', title: 'Due today', empty: 'Nothing else due today.' },
  { key: 'awaitingApproval', title: 'Awaiting my approval', empty: 'No approvals waiting for you.' },
  { key: 'raisedByMe', title: 'Raised by me', empty: 'Nothing open that you raised.' },
];

export function TaskLists({ data, isOwner, loading }: { data?: HomeLists; isOwner?: boolean; loading?: boolean }) {
  const now = data ? new Date(data.now) : new Date();
  return (
    <div id="tasks" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 520px), 1fr))', gap: 16 }}>
      {SECTIONS.map((s) => {
        const rows = data?.[s.key] ?? [];
        return (
          <Card key={s.key}>
            <CardTitle action={rows.length ? String(rows.length) : undefined}>{s.title}</CardTitle>
            {rows.length === 0 ? <EmptyState title={loading ? 'Loading…' : s.empty} /> : rows.map((t) => <TaskRow key={t.id} task={t} now={now} isOwner={isOwner} />)}
          </Card>
        );
      })}
    </div>
  );
}
