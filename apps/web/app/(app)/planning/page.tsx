'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Button, Card, CardTitle, EmptyState, KpiCard, ListItem, PageHeader, Pill, Row, StatusPill, Table, formatDateTime, formatDayMonth, formatQty, formatTime, humanize, useToast } from '@mahisys/ui';
import { istStartOfDay } from '@mahisys/domain';
import { post, type Paged } from '@/lib/api';
import { addDaysStr, istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';
import type { JobCard, Machine, SalesOrder } from '@/lib/types';
import { useQueryClient } from '@tanstack/react-query';
import { PlaceJob } from './forms';

interface Slot { id: string; machine_id: string; kind: string; job_card_id: string | null; start_at: string; end_at: string; job_card?: JobCard & { work_order: { doc_no: string; sales_order_id: string | null } } }
interface Board { machines: Machine[]; slots: Slot[] }
interface MrpRun {
  id: string;
  kind: string;
  trigger: string;
  status: string;
  progress: number;
  started_at: string;
  completed_at: string | null;
  result: { created?: { indents?: string[]; work_orders?: string[] }; shortages?: { item: string; item_code: string; qty: number; late: boolean; firstShortDate: string }[]; exceptions?: unknown[]; planned_orders?: number } | null;
}

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/** Monday of the IST week containing `d` (YYYY-MM-DD). */
function mondayOf(d: string) {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDaysStr(d, dow === 0 ? -6 : 1 - dow);
}
function isoWeek(d: string) {
  const t = new Date(`${d}T00:00:00Z`);
  const day = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - day + 3);
  const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((t.getTime() - first.getTime()) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
}

const GRID = '150px repeat(6, minmax(0, 1fr)) 90px';

export default function PlanningPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const plantId = usePlantId();
  const today = istToday();
  const mon = mondayOf(today);
  const days = Array.from({ length: 6 }, (_, i) => addDaysStr(mon, i));
  const from = istStartOfDay(mon).toISOString();
  const to = istStartOfDay(addDaysStr(mon, 6)).toISOString();
  const board = useApi<Board>(plantId ? '/planning/board' : null, { plant_id: plantId, from, to });
  const runs = useApi<MrpRun[]>('/planning/mrp');
  const cards = useApi<JobCard[]>('/production/job-cards');
  const orders = useApi<Paged<SalesOrder>>('/sales/orders', { pageSize: 500, sort: 'promised_date' });
  const wcs = useLookup('work_centre');
  const items = useLookup('item');
  const [drag, setDrag] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const runMrp = useAction<void>(() => '/planning/mrp', { body: () => ({ plant_id: plantId }), invalidate: ['/planning', '/purchase', '/production'], success: (r: unknown) => `MRP run finished: ${(r as MrpRun)?.result?.planned_orders ?? 0} planned orders.` });

  const latest = runs.data?.[0];
  const shortages = latest?.result?.shortages ?? [];
  const now = new Date();
  const late = (cards.data ?? []).filter((c) => c.planned_end && new Date(c.planned_end) < now && c.status !== 'completed');
  const weekEnd = addDaysStr(mon, 6);
  const dueThisWeek = (orders.data?.data ?? []).filter((o) => o.promised_date && o.promised_date.slice(0, 10) >= mon && o.promised_date.slice(0, 10) <= weekEnd && !['closed', 'dispatched', 'cancelled'].includes(o.status));

  const rows = useMemo(() => {
    const machines = board.data?.machines ?? [];
    return machines.map((m) => {
      const slots = (board.data?.slots ?? []).filter((s) => s.machine_id === m.id);
      const minutes = slots.reduce((s, x) => s + (Math.min(new Date(x.end_at).getTime(), new Date(to).getTime()) - Math.max(new Date(x.start_at).getTime(), new Date(from).getTime())) / 60000, 0);
      const avail = Number(wcs.map.get(m.work_centre_id)?.available_minutes_per_day ?? 960) * 6;
      return { m, slots, load: avail ? Math.round((minutes / avail) * 100) : 0 };
    });
  }, [board.data, wcs.map, from, to]);
  const plantLoad = rows.length ? Math.round(rows.reduce((s, r) => s + r.load, 0) / rows.length) : 0;
  const overloaded = rows.filter((r) => r.load > 100);

  const col = (iso: string) => {
    const d = new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 10);
    return Math.max(0, Math.min(5, days.indexOf(d) < 0 ? (d < mon ? 0 : 5) : days.indexOf(d)));
  };

  async function move(jobCardId: string, machineId: string, day: string) {
    try {
      // ASSUMPTION: a job dropped on a day starts at the first shift, 08:00 IST.
      await post('/planning/schedule', { job_card_id: jobCardId, machine_id: machineId, start_at: new Date(istStartOfDay(day).getTime() + 8 * 3600_000).toISOString() });
      toast('Rescheduled. Promised dates were recalculated.', 'ok');
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/planning') });
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }

  return (
    <>
      <PageHeader
        title={`Machine loading · Week ${isoWeek(today)}`}
        sub={[`${board.data?.machines.length ?? 0} machines`, latest ? `MRP last run ${formatDayMonth(latest.started_at)} ${formatTime(latest.started_at)} (${humanize(latest.trigger).toLowerCase()})` : 'MRP not run yet'].join(' · ')}
        actions={
          <>
            <Button disabled={!plantId || runMrp.isPending} onClick={() => runMrp.mutate()}>
              {runMrp.isPending ? 'Running MRP…' : 'Run MRP'}
            </Button>
            <Button disabled={!board.data?.machines.length} onClick={() => setPlacing(true)}>Place a job</Button>
            <Button onClick={() => document.getElementById('shortages')?.scrollIntoView({ behavior: 'smooth' })}>Shortage list</Button>
            <Link className="btn pri" href="/production?tab=work-orders">
              Release work orders
            </Link>
          </>
        }
      />
      <Row>
        <KpiCard label="Plant load" value={`${plantLoad}%`} tone="b" note={`${rows.length} machines · this week`} />
        <KpiCard label="Jobs running late" value={late.length} tone={late.length ? 'r' : 'g'} note={late.length ? `${new Set(late.map((c) => c.work_order?.doc_no)).size} work orders behind plan` : 'All jobs on plan'} />
        <KpiCard label="Material shortages" value={shortages.length} tone={shortages.length ? 'a' : 'g'} note={latest?.result?.created?.indents?.length ? `Indents raised: ${latest.result.created.indents.length}` : shortages.length ? 'From the last MRP run' : 'None in the last MRP run'} />
        <KpiCard label="Orders due this week" value={dueThisWeek.length} tone="g" note={`${dueThisWeek.filter((o) => !o.at_risk).length} on track`} />
      </Row>
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle action="Drag to reschedule, or use Place a job">Schedule board</CardTitle>
          <div className="boardscroll">
            <div>
              <div className="brd hdr" style={{ gridTemplateColumns: GRID }}>
                <div>MACHINE</div>
                {days.map((d) => (
                  <div key={d}>
                    {DOW[new Date(`${d}T00:00:00Z`).getUTCDay()]} {Number(d.slice(8))}
                  </div>
                ))}
                <div style={{ textAlign: 'right' }}>LOAD</div>
              </div>
              {rows.length === 0 && <EmptyState title={board.isLoading ? 'Loading…' : 'No machines in this plant'} />}
              {rows.map(({ m, slots, load }) => {
                const used = new Set<number>();
                slots.forEach((s) => {
                  for (let c = col(s.start_at); c <= col(s.end_at); c++) used.add(c);
                });
                return (
                  <div className="brd" key={m.id} style={{ gridTemplateColumns: GRID }}>
                    <div style={{ gridColumn: 1, gridRow: 1 }}>
                      <b>{m.code}</b>
                    </div>
                    {days.map((d, i) => (
                      <div
                        key={d}
                        style={{ gridColumn: i + 2, gridRow: 1, minHeight: 34, borderRadius: 8 }}
                        className={used.has(i) ? undefined : m.status === 'down' && d === today ? 'chip pr' : 'chip free'}
                        onDragOver={(e) => drag && e.preventDefault()}
                        onDrop={() => drag && move(drag, m.id, d)}
                      >
                        {used.has(i) ? null : m.status === 'down' && d === today ? 'Breakdown' : 'Free'}
                      </div>
                    ))}
                    {slots.map((s) => {
                      const a = col(s.start_at);
                      const b = col(s.end_at);
                      const tone = s.kind === 'pm' ? 'pa' : s.kind === 'breakdown' ? 'pr' : (s.job_card?.seq ?? 0) % 20 === 0 ? 'pb' : 'pc';
                      const label = s.kind === 'pm' ? 'PM slot' : s.kind === 'breakdown' ? 'Breakdown' : `${s.job_card?.work_order.doc_no ?? 'Job'} · ${s.job_card?.operation_name ?? ''}`;
                      return (
                        <div
                          key={s.id}
                          className={`chip ${tone}`}
                          style={{ gridColumn: `${a + 2} / span ${b - a + 1}`, gridRow: 1, cursor: s.job_card_id ? 'grab' : undefined }}
                          draggable={!!s.job_card_id}
                          onDragStart={() => setDrag(s.job_card_id)}
                          onDragEnd={() => setDrag(null)}
                          title={`${label} · ${formatDateTime(s.start_at)} to ${formatDateTime(s.end_at)}`}
                        >
                          {label}
                        </div>
                      );
                    })}
                    <div style={{ gridColumn: 8, gridRow: 1, textAlign: 'right', fontWeight: 700 }} className={load > 100 ? 'r' : load > 0 ? 'g' : 'm'}>
                      {load}%
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {overloaded.length > 0 && (
            <div className="note pr" style={{ marginTop: 6 }}>
              <b>{overloaded.map((r) => `${r.m.code} overloaded by ${r.load - 100}%`).join('; ')}.</b> Drag a job to a free day or another machine; the order&apos;s promised date is recalculated.
            </div>
          )}
          {latest && (
            <>
              <div className="ct" style={{ marginTop: 18 }}>MRP runs</div>
              <Table rowKey={(r) => r.id} rows={runs.data ?? []} columns={[
                { key: 's', header: 'Started', render: (r) => formatDateTime(r.started_at) },
                { key: 'k', header: 'Kind', render: (r) => humanize(r.kind) },
                { key: 't', header: 'Trigger', render: (r) => humanize(r.trigger) },
                { key: 'p', header: 'Planned orders', num: true, render: (r) => r.result?.planned_orders ?? 0 },
                { key: 'w', header: 'Work orders', render: (r) => (r.result?.created?.work_orders ?? []).join(', ') || '—' },
                { key: 'st', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
              ]} />
            </>
          )}
        </Card>
        <Card flex={1} style={{ minWidth: 300 }}>
          <div id="shortages" />
          <CardTitle action={String(shortages.length)}>Shortages</CardTitle>
          {shortages.length === 0 && <EmptyState title="No shortages">The last MRP run covered every requirement.</EmptyState>}
          {shortages.map((s, i) => (
            <ListItem key={`${s.item}-${i}`} title={items.name(s.item) !== '—' ? items.name(s.item) : s.item_code} subtitle={`${formatQty(s.qty, String(items.map.get(s.item)?.uom ?? ''))} short · from ${formatDayMonth(s.firstShortDate)}`} right={s.late ? <Pill tone="r">Late</Pill> : <Pill tone="b">{latest?.result?.created?.indents?.length ? 'Indent' : 'Planned'}</Pill>} />
          ))}
        </Card>
      </Row>
      <PlaceJob open={placing} onClose={() => setPlacing(false)} cards={cards.data ?? []} machines={board.data?.machines ?? []} />
    </>
  );
}
