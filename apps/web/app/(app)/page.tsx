'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DarkPanel, AttentionItem, EmptyState, FieldBox, KpiCard, ListItem, PageHeader, Pill, ProgressBar, Row, formatMoney, formatLongDay, toPaise, useToast } from '@mahisys/ui';
import { downloadCsv, getSessionUser, post, type Paged } from '@/lib/api';
import { addDaysStr, istToday, useApi, useMe } from '@/lib/hooks';
import { entityHref, entityTag } from '@/lib/links';
import type { DashboardData, HomeLists, SalesOrder } from '@/lib/types';
import { TaskLists } from '@/components/TaskLists';

function greeting(now: Date) {
  const h = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Last 7 working days (Mon–Sat, IST), oldest first. */
function lastWorkingDays(today: string, n = 7): string[] {
  const out: string[] = [];
  let d = addDaysStr(today, -1);
  while (out.length < n) {
    if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) out.unshift(d);
    d = addDaysStr(d, -1);
  }
  return out;
}

function ProductionChart({ production }: { production: DashboardData['production'] }) {
  const days = lastWorkingDays(istToday());
  const vals = days.map((d) => ({ d, actual: production[d]?.actual ?? 0, plan: production[d]?.plan }));
  const max = Math.max(1, ...vals.map((v) => Math.max(v.actual, v.plan ?? 0))) * 1.12;
  const hasPlan = vals.some((v) => v.plan !== undefined);
  return (
    <>
      <div style={{ height: 300 }}>
        <div className="bars">
          {vals.map((v) => (
            <div className="bc" key={v.d} title={`${v.d}: ${v.actual} good pieces${v.plan !== undefined ? ` of ${v.plan} planned` : ''}`}>
              <div className="bb">
                {hasPlan && <div className="pl" style={{ height: `${((v.plan ?? 0) / max) * 100}%` }} />}
                <div className="ac" style={{ height: `${(v.actual / max) * 100}%`, minHeight: v.actual ? 2 : 0 }} />
              </div>
              {DOW[new Date(`${v.d}T00:00:00Z`).getUTCDay()]}
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 18, fontSize: 12.5, color: '#6B7499', marginTop: 10 }}>
        {hasPlan && (
          <span>
            <span className="pill pn">&nbsp;</span> Plan
          </span>
        )}
        <span>
          <span className="pill pb">&nbsp;</span> Actual good pieces
        </span>
      </div>
    </>
  );
}

function AskBox() {
  const [q, setQ] = useState('');
  const [a, setA] = useState<{ answer: string; link?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <>
      {a && (
        <div className="ait">
          {a.answer} {a.link && <Link href={a.link.replace('/production/work-orders/', '/costing?wo=')}>Open →</Link>}
        </div>
      )}
      <form
        className="ask"
        onSubmit={async (e) => {
          e.preventDefault();
          if (q.trim().length < 2) return;
          setBusy(true);
          try {
            setA(await post<{ answer: string; link?: string }>('/dashboard/ask', { q: q.trim() }));
          } catch (ex) {
            toast((ex as Error).message, 'bad');
          } finally {
            setBusy(false);
          }
        }}
      >
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything — “Where is SO-2284?”" aria-label="Ask a question" />
        <button type="submit" disabled={busy}>
          Ask
        </button>
      </form>
    </>
  );
}

function OwnerDashboard() {
  const router = useRouter();
  const toast = useToast();
  const dash = useApi<DashboardData>('/dashboard', undefined, { refetchInterval: 60_000 });
  const invoices = useApi<Paged<{ sales_order_id: string | null; doc_date: string; status: string }>>('/dispatch/invoices', { pageSize: 200, sort: '-doc_date' });
  const orders = useApi<Paged<SalesOrder>>('/sales/orders', { pageSize: 200, sort: '-doc_date' });
  const vendors = useApi<Paged<{ on_time_percent: string | null }>>('/masters/vendor', { pageSize: 500, sort: 'code' });
  const m = dash.data?.metrics ?? {};
  const name = getSessionUser()?.name?.split(' ')[0] ?? '';
  const now = new Date();
  const yesterday = lastWorkingDays(istToday(), 1)[0];
  const outputYesterday = dash.data?.production[yesterday];
  const bigApprovals = (dash.data?.approvals ?? []).filter((t) => (toPaise(t.impact_amount_paise) ?? 0n) >= 10_000_000n).length;

  // On-time delivery: share of invoices dated on or before their order's promised date.
  const onTime = useMemo(() => {
    const promised = new Map((orders.data?.data ?? []).map((o) => [o.id, o.promised_date]));
    const inv = (invoices.data?.data ?? []).filter((i) => i.status !== 'cancelled' && i.sales_order_id && promised.get(i.sales_order_id));
    if (!inv.length) return null;
    return Math.round((inv.filter((i) => i.doc_date.slice(0, 10) <= String(promised.get(i.sales_order_id!)).slice(0, 10)).length / inv.length) * 100);
  }, [orders.data, invoices.data]);
  const vendorOnTime = useMemo(() => {
    const v = (vendors.data?.data ?? []).map((x) => (x.on_time_percent === null ? null : Number(x.on_time_percent))).filter((x): x is number => x !== null && Number.isFinite(x));
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  }, [vendors.data]);

  const machines = m.machines ?? {};
  const attention = dash.data?.attention ?? [];

  return (
    <>
      <PageHeader
        title={`${greeting(now)}${name ? `, ${name}` : ''}`}
        sub={`Here's your plant at a glance · ${formatLongDay(now)}`}
        actions={
          <>
            <Button onClick={() => downloadCsv('/sales/orders', { sort: '-doc_date' }, 'open-orders').catch((e: Error) => toast(e.message, 'bad'))}>Export</Button>
            <Button variant="primary" onClick={() => router.push('/sales')}>
              + New Sales Order
            </Button>
          </>
        }
      />
      <Row>
        <KpiCard label="Order book" value={formatMoney(m.order_book?.paise, { compact: true })} tone="a" note={m.order_book ? `${m.order_book.open_orders} open orders · ${m.order_book.at_risk} at risk` : undefined} />
        <KpiCard label="Output yesterday" value={outputYesterday ? outputYesterday.actual.toLocaleString('en-IN') : '0'} unit={outputYesterday?.plan ? `of ${outputYesterday.plan}` : 'good pcs'} tone="g" note={outputYesterday?.plan ? `${Math.round((outputYesterday.actual / outputYesterday.plan) * 100)}% of plan` : 'From production entries'} />
        <KpiCard label="Receivables overdue" value={formatMoney(m.receivables_overdue?.paise, { compact: true })} tone="r" note={m.receivables_overdue ? `${m.receivables_overdue.invoices} invoices · oldest ${m.receivables_overdue.oldest_days} days` : undefined} />
        <KpiCard label="Pending approvals" value={m.pending_approvals?.count ?? 0} tone="b" note={<Link href="#tasks">{bigApprovals} above ₹1 L · tap to review</Link>} />
      </Row>
      <Row style={{ flex: 1 }}>
        <Card flex={3} style={{ display: 'flex', flexDirection: 'column' }}>
          <CardTitle action="All lines ▾">Production vs plan — last 7 working days</CardTitle>
          <ProductionChart production={dash.data?.production ?? {}} />
        </Card>
        <DarkPanel tag="NEEDS ATTENTION" title={`${attention.length} ${attention.length === 1 ? 'thing needs' : 'things need'} you today`} flex={2}>
          {attention.length === 0 && <div className="ait">Nothing is overdue or escalated.</div>}
          {attention.slice(0, 4).map((t) => {
            const href = entityHref(t.entity_type, t.entity_id);
            return (
              <AttentionItem key={t.id}>
                {t.priority === 'critical' || t.escalation_level > 0 ? '▲ ' : ''}
                {t.title}
                {t.impact_amount_paise ? ` · ${formatMoney(t.impact_amount_paise, { compact: true })}` : ''}
                {t.escalation_level > 0 ? ` Escalated L${t.escalation_level}.` : ''}{' '}
                {href && <Link href={href}>Open →</Link>}
              </AttentionItem>
            );
          })}
          <AskBox />
        </DarkPanel>
      </Row>
      <Row>
        <Card flex={1}>
          <CardTitle action="View all" href="#tasks">Pending approvals</CardTitle>
          {(dash.data?.approvals ?? []).length === 0 && <EmptyState title="No approvals waiting" />}
          {(dash.data?.approvals ?? []).slice(0, 3).map((t) => (
            <ListItem key={t.id} title={t.title} subtitle={t.impact_amount_paise ? formatMoney(t.impact_amount_paise, { compact: true }) : undefined} right={<Pill tone="b">{entityTag(t.entity_type)}</Pill>} />
          ))}
        </Card>
        <Card flex={1}>
          <CardTitle>Delivery performance</CardTitle>
          <div className="li" style={{ border: 'none', paddingBottom: 4 }}>
            <span>On-time delivery</span>
            <b>{onTime === null ? 'No dispatches yet' : `${onTime}%`}</b>
          </div>
          <ProgressBar percent={onTime ?? 0} label="On-time delivery" tone={onTime !== null && onTime < 80 ? 'amber' : 'default'} />
          <div className="li" style={{ border: 'none', paddingBottom: 4 }}>
            <span>Vendor on-time</span>
            <b>{vendorOnTime === null ? 'Not rated yet' : `${vendorOnTime}%`}</b>
          </div>
          <ProgressBar percent={vendorOnTime ?? 0} label="Vendor on-time" tone={vendorOnTime !== null && vendorOnTime < 85 ? 'amber' : 'default'} />
        </Card>
        <Card flex={1}>
          <CardTitle>Machines right now</CardTitle>
          <div style={{ display: 'flex', gap: 10 }}>
            <FieldBox label="Running" valueClass="g" style={{ margin: 0, flex: 1 }}>
              <span style={{ fontSize: 22 }}>{machines.running ?? 0}</span>
            </FieldBox>
            <FieldBox label="Idle" valueClass="a" style={{ margin: 0, flex: 1 }}>
              <span style={{ fontSize: 22 }}>{machines.idle ?? 0}</span>
            </FieldBox>
            <FieldBox label="Down" valueClass="r" style={{ margin: 0, flex: 1 }}>
              <span style={{ fontSize: 22 }}>{machines.down ?? 0}</span>
            </FieldBox>
          </div>
        </Card>
      </Row>
    </>
  );
}

export default function HomePage() {
  const me = useMe();
  const home = useApi<HomeLists>('/home', undefined, { refetchInterval: 60_000 });
  const isOwner = !!me.data?.roles.some((r) => r.role === 'owner');
  const name = me.data?.name?.split(' ')[0];
  if (me.isLoading) return <EmptyState title="Loading…" />;
  return (
    <>
      {isOwner ? (
        <OwnerDashboard />
      ) : (
        <PageHeader title={`${greeting(new Date())}${name ? `, ${name}` : ''}`} sub={`Your work today · ${formatLongDay(new Date())}`} />
      )}
      {isOwner && <h2 style={{ fontFamily: 'Space Grotesk', fontSize: 19, marginTop: 8 }}>My tasks — sorted by rupee impact</h2>}
      <TaskLists data={home.data} isOwner={isOwner} loading={home.isLoading} />
    </>
  );
}
