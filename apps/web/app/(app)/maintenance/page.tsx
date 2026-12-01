'use client';
import { useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, FieldBox, KpiCard, ListItem, Modal, PageHeader, Pill, ProgressBar, Row, StatusPill, Table, Tabs, formatDate, formatDayMonth, formatQty, formatTime, humanize, type Column, type Tone } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { addDaysStr, istToday, useAction, useApi, useLookup } from '@/lib/hooks';

interface Breakdown { id: string; doc_no: string; machine_id: string; machine_code?: string | null; reported_at: string; attended_at: string | null; closed_at: string | null; symptom: string; cause: string | null; status: string; downtime_entry_id: string | null }
interface Pm { id: string; machine_id: string; name: string; basis: string; interval_days: number | null; next_due: string | null; duration_minutes: number; checklist: string[]; last_done_at: string | null }
interface Tool { id: string; code: string; name: string; kind: string; life_limit: number; life_unit: string; used_life: number; warn_percent: number; status: string }
interface WorkRow { key: string; asset: string; task: string; type: string; when: string; owner: string; status: { label: string; tone: Tone }; sortAt: string; pick: { kind: 'bd' | 'pm' | 'tool'; id: string } }

type Tab = 'work' | 'breakdowns' | 'tools';

function hm(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  return `${Math.floor(m / 60)} h ${m % 60} m`;
}

export default function MaintenancePage() {
  const [tab, setTab] = useState<Tab>('work');
  const [pick, setPick] = useState<WorkRow['pick'] | null>(null);
  const [report, setReport] = useState(false);
  const [bd, setBd] = useState({ machine_id: '', symptom: '' });
  const [closeCause, setCloseCause] = useState('');
  const today = istToday();
  const machines = useLookup('machine');
  const breakdowns = useApi<Paged<Breakdown>>('/maintenance/breakdowns', { pageSize: 200, sort: '-reported_at' });
  const pms = useApi<Pm[]>('/maintenance/pm');
  const tools = useApi<Tool[]>('/maintenance/tools');
  const reportBd = useAction<void>(() => '/maintenance/breakdowns', { body: () => bd, invalidate: ['/maintenance', '/dashboard', '/production'], success: 'Breakdown reported. Maintenance is alerted and the downtime clock has started.' });
  const attend = useAction<string>((id) => `/maintenance/breakdowns/${id}/attend`, { body: () => ({}), invalidate: ['/maintenance', '/home', '/dashboard'], success: 'Marked as attending.' });
  const close = useAction<string>((id) => `/maintenance/breakdowns/${id}/close`, { body: () => ({ cause: closeCause }), invalidate: ['/maintenance', '/home', '/dashboard', '/production'], success: 'Breakdown closed. Machine is back on the plan.' });
  const completePm = useAction<string>((id) => `/maintenance/pm/${id}/complete`, { body: () => ({}), invalidate: ['/maintenance'], success: 'PM done. Next due date set.' });

  const all = breakdowns.data?.data ?? [];
  const open = all.filter((b) => b.status !== 'closed');
  const weekEnd = addDaysStr(today, 7);
  const pmWeek = (pms.data ?? []).filter((p) => p.next_due && p.next_due.slice(0, 10) <= weekEnd);
  const nearLife = (tools.data ?? []).filter((t) => t.used_life / t.life_limit >= (t.warn_percent ?? 90) / 100 - 0.1);
  const monthStart = `${today.slice(0, 8)}01`;
  const closedMonth = all.filter((b) => b.closed_at && b.closed_at.slice(0, 10) >= monthStart);
  const mttr = closedMonth.length ? closedMonth.reduce((s, b) => s + (new Date(b.closed_at!).getTime() - new Date(b.reported_at).getTime()), 0) / closedMonth.length / 3600_000 : null;

  const rows: WorkRow[] = useMemo(() => [
    ...open.map((b) => ({ key: b.id, asset: machines.code(b.machine_id), task: b.symptom, type: 'Breakdown', when: `Since ${formatTime(b.reported_at)}`, owner: 'Maintenance', status: b.attended_at ? { label: 'Attending', tone: 'r' as Tone } : { label: 'Reported', tone: 'r' as Tone }, sortAt: '0', pick: { kind: 'bd' as const, id: b.id } })),
    ...(pms.data ?? []).map((p) => ({ key: p.id, asset: machines.code(p.machine_id), task: `${p.name} · ${p.checklist.length} checks`, type: 'Preventive', when: formatDayMonth(p.next_due), owner: 'Maintenance', status: p.next_due && p.next_due.slice(0, 10) < today ? { label: 'Overdue', tone: 'r' as Tone } : p.next_due && p.next_due.slice(0, 10) <= weekEnd ? { label: 'Scheduled', tone: 'g' as Tone } : { label: 'Planned', tone: 'b' as Tone }, sortAt: `1${p.next_due ?? '9'}`, pick: { kind: 'pm' as const, id: p.id } })),
    ...nearLife.map((t) => ({ key: t.id, asset: `${humanize(t.kind)} ${t.code}`, task: 'Refurbish before next run', type: 'Tool life', when: `${formatQty(t.life_limit - t.used_life)} ${t.life_unit} left`, owner: 'Tool room', status: t.used_life >= t.life_limit ? { label: 'At limit', tone: 'r' as Tone } : { label: 'Due soon', tone: 'a' as Tone }, sortAt: '2', pick: { kind: 'tool' as const, id: t.id } })),
  ].sort((a, b) => a.sortAt.localeCompare(b.sortAt)), [open, pms.data, nearLife, machines, today, weekEnd]);

  const current = pick ?? rows[0]?.pick ?? null;
  const selBd = current?.kind === 'bd' ? all.find((b) => b.id === current.id) : undefined;
  const selPm = current?.kind === 'pm' ? pms.data?.find((p) => p.id === current.id) : undefined;
  const machineId = selBd?.machine_id ?? selPm?.machine_id;
  const history = all.filter((b) => b.machine_id === machineId && b.status === 'closed').slice(0, 4);
  const tool = current?.kind === 'tool' ? tools.data?.find((t) => t.id === current.id) : (tools.data ?? []).slice().sort((a, b) => b.used_life / b.life_limit - a.used_life / a.life_limit)[0];

  const bdCols: Column<Breakdown>[] = [
    { key: 'n', header: 'Ticket', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'm', header: 'Machine', sort: 'machine_id', render: (r) => r.machine_code ?? machines.code(r.machine_id) },
    { key: 's', header: 'Symptom', render: (r) => r.symptom },
    { key: 'r', header: 'Reported', sort: 'reported_at', render: (r) => `${formatDate(r.reported_at)} ${formatTime(r.reported_at)}` },
    { key: 'd', header: 'Down for', render: (r) => hm((r.closed_at ? new Date(r.closed_at) : new Date()).getTime() - new Date(r.reported_at).getTime()) },
    { key: 'st', header: 'Status', sort: 'status', render: (r) => <StatusPill status={r.status} /> },
  ];

  return (
    <>
      <PageHeader
        title="Maintenance"
        sub={`${machines.rows.length} machines · ${(tools.data ?? []).length} tools and dies tracked · ${open.length} breakdown${open.length === 1 ? '' : 's'} open`}
        actions={
          <>
            <Button onClick={() => setTab('work')}>PM calendar</Button>
            <Button onClick={() => setTab('tools')}>Tools</Button>
            <Button variant="primary" onClick={() => setReport(true)}>+ Breakdown ticket</Button>
          </>
        }
      />
      <Row>
        <KpiCard label="Breakdowns open" value={open.length} tone={open.length ? 'r' : 'g'} note={open[0] ? `${machines.code(open[0].machine_id)} · ${hm(Date.now() - new Date(open[0].reported_at).getTime())}` : 'All machines up'} />
        <KpiCard label="PM due this week" value={pmWeek.length} tone="g" note="Slotted on the planning board" />
        <KpiCard label="MTTR this month" value={mttr === null ? '—' : `${Math.round(mttr * 10) / 10} h`} tone="b" note={`${closedMonth.length} breakdowns closed`} />
        <KpiCard label="Tools near life limit" value={nearLife.length} tone="a" note={nearLife.map((t) => t.code).join(' · ') || 'None'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'work', label: 'Work list' }, { key: 'breakdowns', label: 'Breakdown register' }, { key: 'tools', label: 'Tools and dies' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'work' && (
          <Card flex={3}>
            <CardTitle>Work list</CardTitle>
            <Table rowKey={(r) => r.key} rows={rows} onRowClick={(r) => setPick(r.pick)} selectedKey={current?.id} empty={<EmptyState title="Nothing due" />} columns={[
              { key: 'a', header: 'Asset', render: (r) => <b style={{ whiteSpace: 'nowrap' }}>{r.asset}</b> },
              { key: 't', header: 'Task', render: (r) => r.task },
              { key: 'ty', header: 'Type', render: (r) => r.type },
              { key: 'w', header: 'When', render: (r) => r.when },
              { key: 'o', header: 'Owner', render: (r) => r.owner },
              { key: 's', header: 'Status', render: (r) => <Pill tone={r.status.tone}>{r.status.label}</Pill> },
            ]} />
          </Card>
        )}
        {tab === 'breakdowns' && <ListCard<Breakdown> title="Breakdown register" path="/maintenance/breakdowns" exportName="breakdowns" defaultSort="-reported_at" columns={bdCols} searchPlaceholder="Search ticket or symptom" onRowClick={(r) => setPick({ kind: 'bd', id: r.id })} selectedKey={current?.id} />}
        {tab === 'tools' && (
          <Card flex={3}>
            <CardTitle>Tools, dies and moulds</CardTitle>
            <Table rowKey={(t) => t.id} rows={tools.data ?? []} onRowClick={(t) => setPick({ kind: 'tool', id: t.id })} selectedKey={current?.id} columns={[
              { key: 'c', header: 'Code', render: (t) => <b>{t.code}</b> },
              { key: 'n', header: 'Name', render: (t) => t.name },
              { key: 'k', header: 'Kind', render: (t) => humanize(t.kind) },
              { key: 'u', header: 'Used', num: true, render: (t) => `${formatQty(t.used_life)} of ${formatQty(t.life_limit)} ${t.life_unit}` },
              { key: 'p', header: 'Life used', render: (t) => <ProgressBar percent={(t.used_life / t.life_limit) * 100} tone={t.used_life / t.life_limit >= t.warn_percent / 100 ? 'amber' : 'default'} label={`${t.code} life used`} /> },
              { key: 's', header: 'Status', render: (t) => <StatusPill status={t.status} /> },
            ]} />
          </Card>
        )}
        <Card flex={2}>
          {selBd ? (
            <>
              <CardTitle>{`${machines.code(selBd.machine_id)} · breakdown ${selBd.doc_no}`}</CardTitle>
              <FieldBox label="Reported">{`${formatTime(selBd.reported_at)} · “${selBd.symptom}”`}</FieldBox>
              <FieldBox label="Down for" valueClass={selBd.status !== 'closed' ? 'r' : undefined}>{hm((selBd.closed_at ? new Date(selBd.closed_at) : new Date()).getTime() - new Date(selBd.reported_at).getTime())}{selBd.cause ? ` · cause: ${selBd.cause}` : ''}</FieldBox>
              {selBd.status !== 'closed' && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
                  {!selBd.attended_at && <Button onClick={() => attend.mutate(selBd.id)}>Attending</Button>}
                  <input className="inp" style={{ flex: 1, minWidth: 160 }} placeholder="Cause found" value={closeCause} onChange={(e) => setCloseCause(e.target.value)} aria-label="Cause found" />
                  <Button variant="primary" disabled={closeCause.length < 3} onClick={() => close.mutate(selBd.id)}>Close ticket</Button>
                </div>
              )}
            </>
          ) : selPm ? (
            <>
              <CardTitle>{`${machines.code(selPm.machine_id)} · ${selPm.name}`}</CardTitle>
              <FieldBox label="Next due">{`${formatDate(selPm.next_due)} · ${selPm.duration_minutes} min`}</FieldBox>
              <FieldBox label="Checklist">{selPm.checklist.join(' · ')}</FieldBox>
              <Button variant="primary" onClick={() => completePm.mutate(selPm.id)}>Mark PM done</Button>
            </>
          ) : (
            <CardTitle>Details</CardTitle>
          )}
          {tool && (
            <>
              <div className="ct" style={{ marginTop: 16 }}>{`${humanize(tool.kind)} ${tool.code} life`}</div>
              <div className="li" style={{ border: 'none', paddingBottom: 4 }}>
                <span>{`${formatQty(tool.used_life)} of ${formatQty(tool.life_limit)} ${tool.life_unit}`}</span>
                <b>{Math.round((tool.used_life / tool.life_limit) * 100)}%</b>
              </div>
              <ProgressBar percent={(tool.used_life / tool.life_limit) * 100} tone={tool.used_life / tool.life_limit >= tool.warn_percent / 100 ? 'amber' : 'default'} label="Tool life" />
            </>
          )}
          {machineId && (
            <>
              <div className="ct" style={{ marginTop: 16 }}>{`${machines.code(machineId)} history`}</div>
              {history.length === 0 && <EmptyState title="No closed breakdowns" />}
              {history.map((h) => (
                <ListItem key={h.id} title={h.cause ?? h.symptom} subtitle={`${formatDate(h.reported_at)} · ${hm(new Date(h.closed_at!).getTime() - new Date(h.reported_at).getTime())} down`} />
              ))}
            </>
          )}
        </Card>
      </Row>
      <Modal open={report} title="Report a breakdown" onClose={() => setReport(false)} actions={<Button variant="primary" disabled={!bd.machine_id || bd.symptom.length < 3 || reportBd.isPending} onClick={() => reportBd.mutate(undefined, { onSuccess: () => setReport(false) })}>Report</Button>}>
        <Field label="Machine" id="bd-m"><Select id="bd-m" value={bd.machine_id} onChange={(v) => setBd({ ...bd, machine_id: v })} options={machines.rows.map((m) => ({ value: m.id, label: `${m.code} · ${m.name}` }))} /></Field>
        <Field label="What is wrong" id="bd-s"><input id="bd-s" className="inp" value={bd.symptom} onChange={(e) => setBd({ ...bd, symptom: e.target.value })} placeholder="For example: spindle alarm 2031, not starting" /></Field>
      </Modal>
    </>
  );
}
