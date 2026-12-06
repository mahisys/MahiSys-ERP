'use client';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, Drawer, EmptyState, FieldBox, ListItem, Modal, PageHeader, Pill, StatusPill, Stepper, formatDate, formatDateTime, humanize, useToast, type Tone } from '@mahisys/ui';
import { api, post } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { useQueryClient } from '@tanstack/react-query';

interface Cond { field: string; op: string; value?: unknown }
interface Action { kind: string; title?: string; task_type?: string; owner_role?: string; owner_role_path?: string; roles?: string[]; notify_roles?: string[]; closes_on?: string[]; actions?: string[]; priority?: string; template?: string; critical?: boolean }
interface Rule { id: string; key: string; name: string; trigger_event: string; conditions: Cond[]; actions: Action[]; active: boolean; version: number; created_at: string; created_by: string | null; versions?: number }
interface Sla { task_type: string; due_after_minutes: number; calendar: string; reminder_offsets: number[]; overdue_repeat_minutes: number | null; escalation_steps: { to_role: string; after_minutes: number }[]; channels: string[]; critical: boolean }
interface TestRes { matched: boolean; steps: { kind: string; title: string; owner_role?: string; due_after_minutes?: number; calendar?: string; reminders_before_due?: number[]; escalation?: { to_role: string; after_minutes: number }[]; roles?: string[] }[] }

type BlockRef = { kind: 'trigger' } | { kind: 'condition'; i: number } | { kind: 'action'; i: number } | { kind: 'reminder'; i: number } | { kind: 'escalation'; i: number; step: number };

const PALETTE = [
  { t: 'Trigger', s: 'Document, date, threshold' },
  { t: 'Condition', s: 'If / else on any field' },
  { t: 'Task', s: 'Assign by role and shift' },
  { t: 'Approval', s: 'By value or category' },
  { t: 'Message', s: 'WhatsApp, email, app' },
  { t: 'Reminder', s: 'Before, at and after due' },
  { t: 'Escalation', s: 'Level 1, 2, 3' },
  { t: 'Update field', s: 'Status, hold, block' },
];

const OPS: Record<string, string> = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', in: 'is one of', exists: 'is present', truthy: 'is yes', falsy: 'is no' };
const role = (r?: string) => (r ? humanize(r) : '—');
const mins = (m: number) => (m >= 1440 && m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m >= 60 ? `${Math.round((m / 60) * 10) / 10} hours` : `${m} minutes`);
const eventLabel = (e: string) => humanize(e.replace(/[._]/g, ' '));
const actionTag = (a: Action): { label: string; tone: Tone } =>
  a.kind === 'task' ? (a.actions?.includes('approve') ? { label: 'APPROVAL', tone: 'b' } : { label: 'TASK', tone: 'g' }) : a.kind === 'update' ? { label: 'UPDATE', tone: 'n' } : { label: 'MESSAGE', tone: 'c' };

export default function WorkflowsPage() {
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const qc = useQueryClient();
  const rules = useApi<Rule[]>('/workflows');
  const slas = useApi<Sla[]>('/admin/sla-rules');
  const key = params.get('rule') ?? rules.data?.find((r) => r.key === 'incoming-inspection')?.key ?? rules.data?.[0]?.key ?? null;
  const base = rules.data?.find((r) => r.key === key);
  const [draft, setDraft] = useState<Rule | null>(null);
  const [sel, setSel] = useState<BlockRef>({ kind: 'trigger' });
  const [history, setHistory] = useState(false);
  const [test, setTest] = useState(false);
  const [sample, setSample] = useState('{}');
  const [result, setResult] = useState<TestRes | null>(null);
  const [saving, setSaving] = useState(false);
  const hist = useApi<Rule[]>(history && key ? `/workflows/${key}/history` : null);

  useEffect(() => {
    if (base) {
      setDraft(structuredClone(base));
      const firstTask = base.actions.findIndex((a) => a.kind === 'task');
      setSel(firstTask >= 0 ? { kind: 'action', i: firstTask } : { kind: 'trigger' });
      setResult(null);
      setSample(JSON.stringify(Object.fromEntries((base.conditions ?? []).filter((c) => c.field.startsWith('payload.')).map((c) => [c.field.slice(8), c.value ?? 'value'])), null, 2));
    }
  }, [base]);

  const r = draft;
  const slaFor = (a?: Action) => (a?.task_type ? slas.data?.find((s) => s.task_type === a.task_type) : undefined);
  const mainTask = r?.actions.find((a) => a.kind === 'task');
  const sla = slaFor(mainTask);
  const dirty = useMemo(() => !!r && !!base && JSON.stringify({ c: r.conditions, a: r.actions, n: r.name, act: r.active }) !== JSON.stringify({ c: base.conditions, a: base.actions, n: base.name, act: base.active }), [r, base]);

  if (rules.isLoading) return <EmptyState title="Loading…" />;
  if (!r) return <EmptyState title="No workflow rules yet" />;

  type Blk = { ref: BlockRef; tag: string; tone: Tone; title: string; sub: string };
  const blocks: Blk[] = [
    { ref: { kind: 'trigger' }, tag: 'TRIGGER', tone: 'b', title: `When ${eventLabel(r.trigger_event).toLowerCase()}`, sub: `Event ${r.trigger_event}` },
    ...r.conditions.map((c, i) => ({ ref: { kind: 'condition' as const, i }, tag: 'CONDITION', tone: 'c' as Tone, title: `If ${humanize(c.field.replace(/^payload\./, ''))} ${OPS[c.op] ?? c.op}${c.value !== undefined ? ` ${Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}` : ''}`, sub: c.field })),
    ...r.actions.flatMap((a, i) => {
      const t = actionTag(a);
      const s = slaFor(a);
      const out: Blk[] = [{ ref: { kind: 'action', i }, tag: t.label, tone: t.tone, title: a.kind === 'task' ? `Assign “${(a.title ?? a.task_type ?? '').replace(/\{\{[^}]+\}\}/g, '…')}” to ${role(a.owner_role ?? a.owner_role_path?.split('.').pop())}` : `Message ${a.roles?.map(role).join(', ') ?? 'the party'}`, sub: a.kind === 'task' ? `By shift roster${s ? ` · due in ${mins(s.due_after_minutes)} (${s.calendar} time)` : ''}${a.notify_roles?.length ? ` · also tells ${a.notify_roles.map(role).join(', ')}` : ''}` : `${a.critical ? 'Critical · always sent' : 'Held in quiet hours'} · ${(a.title ?? '').replace(/\{\{[^}]+\}\}/g, '…')}` }];
      if (s && a.kind === 'task') {
        out.push({ ref: { kind: 'reminder', i }, tag: 'REMINDER', tone: 'a', title: `Remind on ${s.channels.map(humanize).join(' and ')}`, sub: ['On creation', ...s.reminder_offsets.map((m) => `${mins(m)} before due`), 'at due', s.overdue_repeat_minutes ? `every ${mins(s.overdue_repeat_minutes)} while overdue` : null].filter(Boolean).join(' · ') });
        s.escalation_steps.forEach((e, step) => out.push({ ref: { kind: 'escalation', i, step }, tag: `ESCALATE ${step + 1}`, tone: 'r', title: `${role(e.to_role)}, ${e.after_minutes ? `${mins(e.after_minutes)} after due` : 'when overdue'}`, sub: 'Message includes the document, party, amount and affected orders' }));
      }
      return out;
    }),
  ];
  const same = (a: BlockRef, b: BlockRef) => JSON.stringify(a) === JSON.stringify(b);

  const setAction = (i: number, patch: Partial<Action>) => setDraft({ ...r, actions: r.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const setCond = (i: number, patch: Partial<Cond>) => setDraft({ ...r, conditions: r.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const props = () => {
    if (sel.kind === 'trigger')
      return (
        <>
          <CardTitle>Selected: Trigger</CardTitle>
          <FieldBox label="Runs on event">{r.trigger_event}</FieldBox>
          <FieldBox label="Rule">{r.name}</FieldBox>
          <FieldBox label="Version">{`v${r.version} · ${base?.versions ?? 1} saved`}</FieldBox>
          <FieldBox label="State" onClick={() => setDraft({ ...r, active: !r.active })}>{r.active ? 'Active · tap to pause' : 'Paused · tap to activate'}</FieldBox>
        </>
      );
    if (sel.kind === 'condition') {
      const c = r.conditions[sel.i];
      return (
        <>
          <CardTitle>Selected: Condition</CardTitle>
          <label className="lbl" htmlFor="c-f">Field</label>
          <input id="c-f" className="inp" style={{ marginBottom: 10 }} value={c.field} onChange={(e) => setCond(sel.i, { field: e.target.value })} />
          <label className="lbl" htmlFor="c-o">Test</label>
          <select id="c-o" className="inp" style={{ marginBottom: 10 }} value={c.op} onChange={(e) => setCond(sel.i, { op: e.target.value })}>
            {Object.entries(OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          {!['exists', 'truthy', 'falsy'].includes(c.op) && (
            <>
              <label className="lbl" htmlFor="c-v">Value</label>
              <input id="c-v" className="inp" value={String(c.value ?? '')} onChange={(e) => setCond(sel.i, { value: e.target.value })} />
            </>
          )}
        </>
      );
    }
    const a = r.actions[sel.i];
    const s = slaFor(a);
    if (sel.kind === 'reminder' || sel.kind === 'escalation')
      return (
        <>
          <CardTitle>{`Selected: ${sel.kind === 'reminder' ? 'Reminder' : `Escalation ${sel.step + 1}`}`}</CardTitle>
          <FieldBox label="SLA rule">{a.task_type ? humanize(a.task_type) : '—'}</FieldBox>
          <FieldBox label="Due in">{s ? `${mins(s.due_after_minutes)} · ${s.calendar === 'working' ? 'working calendar' : 'clock time'}` : '—'}</FieldBox>
          {sel.kind === 'escalation' && s && <FieldBox label="Escalates to">{`${role(s.escalation_steps[sel.step].to_role)} · ${s.escalation_steps[sel.step].after_minutes ? mins(s.escalation_steps[sel.step].after_minutes) : 'at due'}`}</FieldBox>}
          <FieldBox label="Channels">{s?.channels.map(humanize).join(' · ') ?? '—'}</FieldBox>
          <FieldBox label="Quiet hours">{s?.critical ? 'Critical: always sent' : 'Held outside shift hours, batched in the digest'}</FieldBox>
        </>
      );
    return (
      <>
        <CardTitle>{`Selected: ${a.kind === 'task' ? 'Task' : 'Message'}`}</CardTitle>
        {a.kind === 'task' && (
          <>
            <label className="lbl" htmlFor="a-r">Assign to role</label>
            <input id="a-r" className="inp" style={{ marginBottom: 10 }} value={a.owner_role ?? a.owner_role_path ?? ''} onChange={(e) => setAction(sel.i, a.owner_role_path ? { owner_role_path: e.target.value } : { owner_role: e.target.value })} />
            <FieldBox label="Resolve by">Shift roster, then backup, then role head</FieldBox>
            <FieldBox label="Due in">{s ? mins(s.due_after_minutes) : '8 working hours (default)'}</FieldBox>
            <FieldBox label="Calendar">{s?.calendar === 'clock' ? 'Clock time' : 'Plant working calendar'}</FieldBox>
            <FieldBox label="Allow actions">{(a.actions?.length ? a.actions : ['acknowledge', 'reschedule', 'reassign']).map(humanize).join(' · ')}</FieldBox>
            <FieldBox label="Closes when">{(a.closes_on ?? []).map(eventLabel).join(' or ') || 'Marked done'}</FieldBox>
          </>
        )}
        <label className="lbl" htmlFor="a-t">Message / title</label>
        <input id="a-t" className="inp" style={{ marginBottom: 10 }} value={a.title ?? ''} onChange={(e) => setAction(sel.i, { title: e.target.value })} />
        <div className="note pg" style={{ fontWeight: 600 }}>✓ No code. Changes apply to new events at once.</div>
      </>
    );
  };

  return (
    <>
      <PageHeader
        title={`Workflow · ${r.name}`}
        sub={
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select className="inp" style={{ width: 'auto', padding: '4px 8px', fontSize: 13 }} aria-label="Workflow rule" value={key ?? ''} onChange={(e) => router.replace(`/workflows?rule=${e.target.value}`)}>
              {(rules.data ?? []).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
            </select>
            <span>{`Runs on ${eventLabel(r.trigger_event).toLowerCase()} · v${r.version} saved ${formatDate(r.created_at)}${r.active ? '' : ' · paused'}`}</span>
          </span>
        }
        actions={
          <>
            <Button onClick={() => setHistory(true)}>Change history</Button>
            <Button onClick={() => setTest(true)}>Test on a sample</Button>
            <Button
              variant="primary"
              disabled={saving || (!dirty && r.active)}
              onClick={async () => {
                setSaving(true);
                try {
                  await api(`/workflows/${r.key}`, { method: 'PUT', body: { name: r.name, trigger_event: r.trigger_event, conditions: r.conditions, actions: r.actions, active: true } });
                  toast('Saved as a new version. It applies to new events only.', 'ok');
                  qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/workflows') });
                } catch (e) {
                  toast((e as Error).message, 'bad');
                } finally {
                  setSaving(false);
                }
              }}
            >
              Save and activate
            </Button>
          </>
        }
      />
      <div className="row" style={{ flex: 1 }}>
        <Card style={{ width: 210, flex: 'none' }}>
          <CardTitle>Blocks</CardTitle>
          {PALETTE.map((p) => (
            <div className="fld" key={p.t} draggable title="Drag onto the canvas">
              <b style={{ display: 'block' }}>{p.t}</b>
              <small style={{ marginBottom: 0 }}>{p.s}</small>
            </div>
          ))}
        </Card>
        <div className="canvas f3">
          {blocks.map((b, idx) => (
            <div key={JSON.stringify(b.ref)}>
              {idx > 0 && <div className="conn" />}
              <button className={`card blk${same(b.ref, sel) ? ' sel' : ''}`} style={{ width: '100%', textAlign: 'left' }} onClick={() => setSel(b.ref)}>
                <Pill tone={b.tone}>{b.tag}</Pill>
                <div style={{ minWidth: 0 }}>
                  <b>{b.title}</b>
                  <div className="sub" style={{ margin: '2px 0 0', fontSize: 13 }}>{b.sub}</div>
                </div>
              </button>
            </div>
          ))}
        </div>
        <Card flex={1} style={{ minWidth: 280 }}>
          {props()}
          {sla && sel.kind === 'trigger' && <div className="note pg" style={{ fontWeight: 600, marginTop: 6 }}>✓ No code. Changes apply to new events at once.</div>}
        </Card>
      </div>
      <Drawer open={history} title="Change history" onClose={() => setHistory(false)}>
        {(hist.data ?? []).map((h) => (
          <ListItem key={h.id} title={`Version ${h.version}`} subtitle={`${formatDateTime(h.created_at)} · ${h.conditions.length} conditions · ${h.actions.length} actions`} right={<StatusPill status={h.active ? 'active' : 'inactive'} label={h.active ? 'Active' : 'Paused'} />} />
        ))}
        {hist.isLoading && <EmptyState title="Loading…" />}
      </Drawer>
      <Modal open={test} title={`Test “${r.name}” on a sample document`} onClose={() => setTest(false)} actions={<Button variant="primary" onClick={async () => { try { setResult(await post<TestRes>(`/workflows/${r.key}/test`, { payload: JSON.parse(sample || '{}') })); } catch (e) { toast(e instanceof SyntaxError ? 'The sample must be valid JSON' : (e as Error).message, 'bad'); } }}>Run dry test</Button>}>
        <label className="lbl" htmlFor="t-s">Sample document fields (JSON)</label>
        <textarea id="t-s" className="inp" rows={6} style={{ fontFamily: 'monospace', fontSize: 13 }} value={sample} onChange={(e) => setSample(e.target.value)} />
        {result && (
          <div style={{ marginTop: 12 }}>
            {result.matched ? (
              <Stepper steps={result.steps.map((s, i) => ({ key: String(i), title: s.title || humanize(s.kind), subtitle: s.kind === 'task' ? `${role(s.owner_role)} · due in ${mins(s.due_after_minutes ?? 0)}${s.escalation?.length ? ` · escalates to ${s.escalation.map((e) => role(e.to_role)).join(', then ')}` : ''}` : `${humanize(s.kind)}${s.roles ? ` to ${s.roles.map(role).join(', ')}` : ''}`, state: 'ok' }))} />
            ) : (
              <div className="note pa">The conditions did not match this sample, so nobody would get anything.</div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
