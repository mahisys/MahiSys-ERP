'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueries } from '@tanstack/react-query';
import { Button, Card, DarkPanel, EmptyState, KpiCard, PageHeader, Pill, ProgressBar, Row, StatusPill, Table, Tabs, formatDate, formatDayMonth, formatQty, formatTime, type Column, type Tone } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { api } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, usePlantId, can, useMe } from '@/lib/hooks';
import type { JobCard, Machine, WorkOrder } from '@/lib/types';
import { DowntimeCard, HandoverCard, NewWorkOrder } from './forms';

type Tab = 'live' | 'work-orders' | 'job-cards' | 'downtime' | 'handover';
interface Oee { availability: number; performance: number; quality: number; oee: number; runMinutes: number }

const n = (v: unknown) => Number(v ?? 0) || 0;

function machineState(m: Machine, job: JobCard | undefined, now: Date): { label: string; tone: Tone; bar: 'default' | 'amber' | 'red' } {
  if (m.status === 'down') return { label: 'Down', tone: 'r', bar: 'red' };
  if (!job) return { label: 'Idle', tone: 'n', bar: 'default' };
  if (job.planned_end && new Date(job.planned_end) < now && job.status !== 'completed') {
    const h = Math.max(1, Math.round((now.getTime() - new Date(job.planned_end).getTime()) / 3600_000));
    return { label: `Late ${h} h`, tone: 'a', bar: 'amber' };
  }
  if (job.status === 'running') return { label: 'Running', tone: 'g', bar: 'default' };
  if (job.status === 'paused') return { label: 'Paused', tone: 'a', bar: 'amber' };
  return { label: 'Ready', tone: 'b', bar: 'default' };
}

export default function ProductionPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>((params.get('tab') as Tab) || 'live');
  const plantId = usePlantId();
  const me = useMe();
  const live = useApi<Machine[]>('/production/live', { plant_id: plantId ?? undefined }, { refetchInterval: 30_000, enabled: !!plantId });
  const cards = useApi<JobCard[]>('/production/job-cards');
  const items = useLookup('item');
  const [sel, setSel] = useState<string | null>(null);
  const [newWo, setNewWo] = useState(false);
  const closeWo = useAction<string>((id) => `/production/work-orders/${id}/close`, { body: () => ({}), invalidate: ['/production', '/costing', '/finance'], success: 'Work order closed. Cost variance is posted to accounts.' });
  const jcAction = useAction<{ id: string; kind: 'start' | 'pause'; machine_id?: string | null }>((b) => `/production/job-cards/${b.id}/${b.kind}`, { body: (b) => (b.kind === 'start' && b.machine_id ? { machine_id: b.machine_id } : {}), invalidate: ['/production', '/planning'], success: 'Job card updated.' });
  const release = useAction<string>((id) => `/production/work-orders/${id}/release`, { body: () => ({}), invalidate: ['/production', '/planning'], success: 'Released. Job cards with QR and the issue list went to stores.' });
  const today = istToday();
  const machines = live.data ?? [];
  const oees = useQueries({ queries: machines.map((m) => ({ queryKey: ['/production/oee', m.id, today], queryFn: () => api<Oee>(`/production/oee/${m.id}`, { query: { date: today } }), staleTime: 60_000, retry: false })) });
  const now = new Date();

  const rows = machines.map((m) => {
    const job = m.jobs?.find((j) => j.status === 'running') ?? m.jobs?.find((j) => j.status === 'paused') ?? m.jobs?.[0];
    return { m, job, state: machineState(m, job, now) };
  });
  const selected = rows.find((r) => r.m.id === sel) ?? rows.find((r) => r.job) ?? rows[0];

  const k = useMemo(() => {
    const active = cards.data ?? [];
    const good = active.reduce((s, c) => s + n(c.good_qty), 0);
    const planned = active.reduce((s, c) => s + n(c.planned_qty), 0);
    const rej = active.reduce((s, c) => s + n(c.reject_qty), 0);
    const o = oees.map((q) => q.data).filter((x): x is Oee => !!x && x.runMinutes > 0);
    const avg = (f: (x: Oee) => number) => (o.length ? Math.round((o.reduce((s, x) => s + f(x), 0) / o.length) * 100) : 0);
    return { good, planned, rej, rejPct: good + rej ? Math.round((rej / (good + rej)) * 1000) / 10 : 0, oee: avg((x) => x.oee), a: avg((x) => x.availability), p: avg((x) => x.performance), q: avg((x) => x.quality) };
  }, [cards.data, oees]);
  const down = machines.filter((m) => m.status === 'down');

  const woCols: Column<WorkOrder>[] = [
    { key: 'n', header: 'Work order', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'i', header: 'Item', sort: 'item_id', render: (r) => r.item_name ?? '—' },
    { key: 'q', header: 'Good / planned', num: true, render: (r) => `${formatQty(r.good_qty)} / ${formatQty(r.qty, r.uom)}` },
    { key: 'ps', header: 'Planned start', sort: 'planned_start', render: (r) => formatDate(r.planned_start) },
    {
      key: 's',
      header: 'Status',
      sort: 'status',
      render: (r) =>
        r.status === 'draft' && can(me.data, 'work_order', 'approve') ? (
          <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><StatusPill status={r.status} /><Button small variant="primary" disabled={release.isPending} onClick={(e) => { e.stopPropagation(); release.mutate(r.id); }}>Release</Button></span>
        ) : r.status === 'completed' && can(me.data, 'work_order', 'approve') ? (
          <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><StatusPill status={r.status} /><Button small variant="primary" disabled={closeWo.isPending} onClick={(e) => { e.stopPropagation(); if (window.confirm(`Close ${r.doc_no}? Its cost is final after closing.`)) closeWo.mutate(r.id); }}>Close</Button></span>
        ) : (
          <StatusPill status={r.status} />
        ),
    },
  ];

  const job = selected?.job;
  return (
    <>
      <PageHeader
        title="Shop floor live"
        sub={`${machines.length} machines · updated ${formatTime(now)} · ${(cards.data ?? []).filter((c) => c.status === 'running').length} jobs running`}
        actions={
          <>
            {can(me.data, 'work_order', 'create') && <Button onClick={() => setNewWo(true)}>+ Work order</Button>}
            <Button onClick={() => setTab('downtime')}>Downtime log</Button>
            <Link className="btn pri" href="/operator">Operator screen</Link>
          </>
        }
      />
      <Row>
        <KpiCard label="Output on open jobs" value={formatQty(k.good)} unit={`/ ${formatQty(k.planned)}`} tone="g" note={k.planned ? `${Math.round((k.good / k.planned) * 100)}% of plan` : 'No open jobs'} />
        <KpiCard label="OEE today" value={`${k.oee}%`} tone="b" note={`Availability ${k.a} · Perf. ${k.p} · Quality ${k.q}`} />
        <KpiCard label="Rejection" value={`${k.rejPct}%`} tone="a" note={`${formatQty(k.rej)} pieces rejected`} />
        <KpiCard label="Machines down" value={down.length} tone={down.length ? 'r' : 'g'} note={down.length ? down.map((m) => m.code).join(', ') : 'All machines available'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'live', label: 'Live board' }, { key: 'work-orders', label: 'Work orders' }, { key: 'job-cards', label: 'Job cards' }, { key: 'downtime', label: 'Downtime' }, { key: 'handover', label: 'Shift handover' }]} value={tab} onChange={setTab} />
      {tab === 'downtime' && (
        <Row style={{ flex: 1 }}>
          <DowntimeCard plantId={plantId} machines={machines} cards={cards.data ?? []} />
        </Row>
      )}
      {tab === 'handover' && (
        <Row style={{ flex: 1 }}>
          <HandoverCard plantId={plantId} />
        </Row>
      )}
      {tab === 'live' && (
        <Row style={{ flex: 1 }}>
          <div className="f3" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))', gap: 12, alignContent: 'start', minWidth: 0 }}>
            {rows.length === 0 && <EmptyState title={live.isLoading ? 'Loading…' : 'No machines'} />}
            {rows.map(({ m, job: j, state }) => {
              const pct = j ? Math.round((n(j.good_qty) / Math.max(1, n(j.planned_qty))) * 100) : 0;
              return (
                <button key={m.id} className="card" style={{ padding: '14px 16px', textAlign: 'left', ...(selected?.m.id === m.id ? { borderColor: '#1800AD' } : {}) }} onClick={() => setSel(m.id)}>
                  <div className="ct" style={{ marginBottom: 6 }}>
                    {m.code}
                    <Pill tone={state.tone}>{state.label}</Pill>
                  </div>
                  <div style={{ fontSize: 13, color: '#6B7499', marginBottom: 8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{j ? `${j.work_order?.doc_no ?? ''} · ${j.operation_name} · Op ${j.seq}` : m.name}</div>
                  <ProgressBar percent={pct} tone={state.bar} label={`${m.code} progress`} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: '#6B7499', marginTop: 6 }}>
                    <span>{j ? `${formatQty(j.good_qty)} of ${formatQty(j.planned_qty)} good` : m.status === 'down' ? 'Maintenance attending' : 'No job loaded'}</span>
                    <b style={{ color: '#141A33' }}>{pct}%</b>
                  </div>
                </button>
              );
            })}
          </div>
          <DarkPanel tag="JOB CARD" title={job ? `${job.work_order?.doc_no ?? ''} · Op ${job.seq} ${job.operation_name}` : selected ? `${selected.m.code} · no job loaded` : 'No machine selected'} flex={1} style={{ minWidth: 320 }}>
            {job ? (
              <>
                <div className="ait">
                  {job.work_order?.item_id ? `${items.name(job.work_order.item_id)} · ` : ''}{job.doc_no}
                  <br />
                  Planned {formatQty(job.planned_qty)} · Done {formatQty(job.good_qty)} · Std cycle {formatQty(job.cycle_minutes)} min
                </div>
                <div style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
                  {[
                    { l: 'Good', v: job.good_qty, c: '#3DE2E5' },
                    { l: 'Rework', v: (job as JobCard & { rework_qty?: string }).rework_qty, c: '#fff' },
                    { l: 'Reject', v: job.reject_qty, c: '#fff' },
                  ].map((x) => (
                    <div key={x.l} className="ait" style={{ flex: 1, textAlign: 'center', margin: 0 }}>
                      <div style={{ fontSize: 12.5, color: '#C9D2F5' }}>{x.l}</div>
                      <div style={{ fontFamily: 'Space Grotesk', fontSize: 30, fontWeight: 700, color: x.c }}>{formatQty(x.v ?? 0)}</div>
                    </div>
                  ))}
                </div>
                <div className="ait">
                  {job.planned_start ? `Planned ${formatDayMonth(job.planned_start)} ${formatTime(job.planned_start)} to ${formatDayMonth(job.planned_end)}. ` : 'Not yet placed on the schedule board. '}The operator scans the job card QR on a phone or tablet, in Marathi, Hindi or English.
                </div>
                <Link className="btn cy" style={{ width: '100%', justifyContent: 'flex-start' }} href={`/operator?token=${encodeURIComponent(job.qr_token)}`}>
                  Open on operator screen →
                </Link>
              </>
            ) : (
              <div className="ait">Release a work order to load job cards on this machine.</div>
            )}
          </DarkPanel>
        </Row>
      )}
      {tab === 'work-orders' && (
        <Row style={{ flex: 1 }}>
          <ListCard<WorkOrder> title="Work orders" path="/production/work-orders" exportName="work-orders" defaultSort="-doc_date" columns={woCols} searchPlaceholder="Search WO no." onRowClick={(r) => router.push(`/costing?wo=${r.id}`)} />
        </Row>
      )}
      {tab === 'job-cards' && (
        <Card>
          <Table
            rowKey={(c) => c.id}
            rows={cards.data ?? []}
            empty={<EmptyState title="No open job cards">Released work orders create one job card per operation.</EmptyState>}
            columns={[
              { key: 'n', header: 'Job card', render: (c) => <b>{c.doc_no}</b> },
              { key: 'w', header: 'Work order', render: (c) => c.work_order?.doc_no ?? '—' },
              { key: 'o', header: 'Operation', render: (c) => `${c.seq} · ${c.operation_name}` },
              { key: 'm', header: 'Machine', render: (c) => machines.find((m) => m.id === c.machine_id)?.code ?? '—' },
              { key: 'q', header: 'Good / planned', num: true, render: (c) => `${formatQty(c.good_qty)} / ${formatQty(c.planned_qty)}` },
              { key: 'p', header: 'Planned start', render: (c) => formatDate(c.planned_start) },
              { key: 's', header: 'Status', render: (c) => <StatusPill status={c.status} /> },
              {
                key: 'a',
                header: '',
                render: (c) => (
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {can(me.data, 'job_card', 'edit') && !c.is_outside && (c.status === 'ready' || c.status === 'paused') && <Button small variant="primary" disabled={jcAction.isPending} onClick={() => jcAction.mutate({ id: c.id, kind: 'start', machine_id: c.machine_id })}>{c.status === 'paused' ? 'Resume' : 'Start'}</Button>}
                    {can(me.data, 'job_card', 'edit') && c.status === 'running' && <Button small disabled={jcAction.isPending} onClick={() => jcAction.mutate({ id: c.id, kind: 'pause' })}>Pause</Button>}
                    <Link className="link" href={`/operator?token=${encodeURIComponent(c.qr_token)}`}>Record output</Link>
                  </span>
                ),
              },
            ]}
          />
        </Card>
      )}
      <NewWorkOrder open={newWo} onClose={() => setNewWo(false)} plantId={plantId} />
    </>
  );
}
