'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardTitle, EmptyState, KpiCard, ListItem, PageHeader, Pill, ProgressBar, Row, Table, formatDate, formatDayMonth, formatMoney, formatQty, humanize, toPaise } from '@mahisys/ui';
import type { Paged } from '@/lib/api';
import { useApi, useLookup } from '@/lib/hooks';
import type { SalesOrder, WorkOrder } from '@/lib/types';
import { costVariance, hasStandardBreakdown } from '@/lib/costing';

interface JobCost { doc_no: string; status: string; qty: string; good_qty: string; standard_paise: string; actual_paise: string; breakdown: Record<string, string>; variance_paise: string; standard_breakdown?: Record<string, string> | null }
interface Recv { invoice_id: string; doc_no: string; customer: string; due_date: string; days_overdue: number; bucket: string; open_paise: string }
interface Pay { bill_id: string; doc_no: string; vendor: string; msme: string | null; due_date: string; days_overdue: number; days_to_due: number; bucket: string; open_paise: string; status: string }

const ELEMENTS: { key: string; label: string }[] = [
  { key: 'material', label: 'Material' },
  { key: 'machine', label: 'Machining' },
  { key: 'labour', label: 'Labour' },
  { key: 'jobwork', label: 'Job work' },
  { key: 'scrap', label: 'Scrap and rework' },
];

const BUCKETS: { key: string; label: string; tone?: string }[] = [
  { key: 'not_due', label: 'Not yet due' },
  { key: '1_30', label: '1 to 30 days overdue' },
  { key: '31_60', label: '31 to 60 days overdue', tone: 'a' },
  { key: '61_90', label: '61 to 90 days overdue', tone: 'r' },
  { key: 'over_90', label: 'Over 90 days overdue', tone: 'r' },
];

/** paise × 100 / base → percent with one decimal, all in bigint. */
const pctOf = (part: bigint, base: bigint) => (base === 0n ? 0 : Number((part * 1000n) / base) / 10);

export default function CostingPage() {
  const router = useRouter();
  const params = useSearchParams();
  const items = useLookup('item');
  const customers = useLookup('customer');
  const wos = useApi<Paged<WorkOrder>>('/production/work-orders', { pageSize: 200, sort: '-doc_date' });
  const woId = params.get('wo') ?? wos.data?.data.find((w) => ['completed', 'closed'].includes(w.status))?.id ?? wos.data?.data[0]?.id ?? null;
  const wo = wos.data?.data.find((w) => w.id === woId);
  const cost = useApi<JobCost>(woId ? `/finance/job-cost/${woId}` : null);
  const so = useApi<{ order: SalesOrder }>(wo?.sales_order_id ? `/sales/orders/${wo.sales_order_id}` : null);
  const recv = useApi<Recv[]>('/finance/receivables');
  const pay = useApi<Pay[]>('/finance/payables');

  const c = cost.data;
  const std = toPaise(c?.standard_paise) ?? 0n;
  const act = toPaise(c?.actual_paise) ?? 0n;
  const variance = toPaise(c?.variance_paise) ?? 0n;
  const good = Number(c?.good_qty ?? 0) || 0;
  const perPiece = (p: bigint) => (good ? p / BigInt(Math.round(good)) : 0n);
  const line = so.data?.order.lines?.find((l) => l.item_id === wo?.item_id);
  const revenue = line && good ? (BigInt(line.rate_paise) * BigInt(Math.round(good * 10000))) / 10000n : null;
  const margin = revenue && revenue > 0n ? pctOf(revenue - act, revenue) : null;

  const ageing = useMemo(() => {
    const m = new Map<string, { sum: bigint; n: number }>();
    for (const r of recv.data ?? []) {
      const x = m.get(r.bucket) ?? { sum: 0n, n: 0 };
      x.sum += BigInt(r.open_paise);
      x.n++;
      m.set(r.bucket, x);
    }
    return m;
  }, [recv.data]);
  const vs = useMemo(() => (hasStandardBreakdown(c?.standard_breakdown) ? costVariance(c!.standard_breakdown!, c!.breakdown ?? {}) : null), [c]);
  const payRows = (pay.data ?? []).slice().sort((a, b) => a.due_date.localeCompare(b.due_date));

  return (
    <>
      <PageHeader
        title={c ? `Job cost · ${c.doc_no}` : 'Job cost'}
        sub={wo ? [wo.item_name ?? items.name(wo.item_id), formatQty(wo.qty, wo.uom), so.data ? `${so.data.order.doc_no} ${customers.name(so.data.order.customer_id)}` : null, humanize(wo.status).toLowerCase(), wo.status === 'closed' ? 'posted to the general ledger' : null].filter(Boolean).join(' · ') : 'Pick a work order'}
        actions={
          <>
            <select className="inp" style={{ width: 220 }} aria-label="Work order" value={woId ?? ''} onChange={(e) => router.replace(`/costing?wo=${e.target.value}`)}>
              {(wos.data?.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.doc_no} · {w.item_name ?? items.name(w.item_id)}
                </option>
              ))}
            </select>
            <Link className="btn pri" href="/purchase">Payment proposal</Link>
          </>
        }
      />
      <Row>
        <KpiCard label="Standard cost" value={formatMoney(std)} tone="b" note={`${formatMoney(perPiece(std))} per piece`} />
        <KpiCard label="Actual cost" value={formatMoney(act)} tone={act > std ? 'r' : 'g'} note={`${formatMoney(perPiece(act))} per piece`} />
        <KpiCard label="Variance" value={formatMoney(variance, { signed: true })} tone={variance > 0n ? 'r' : 'g'} note={std ? `${Math.abs(pctOf(variance, std))}% ${variance > 0n ? 'over' : 'under'} standard` : '—'} />
        <KpiCard label="Margin on this job" value={margin === null ? '—' : `${margin}%`} tone="a" note={line ? `Sold at ${formatMoney(line.rate_paise)} per piece` : 'No sales order linked'} />
      </Row>
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>{vs ? 'Standard vs actual by element' : 'Actual cost by element'}</CardTitle>
          {!c ? (
            <EmptyState title={cost.isLoading ? 'Loading…' : 'No cost yet'} />
          ) : vs ? (
            <Table
              rowKey={(e) => e.key}
              rows={vs.rows}
              columns={[
                { key: 'e', header: 'Element', render: (e) => <b>{e.label}</b> },
                { key: 's', header: 'Standard ₹', num: true, render: (e) => formatMoney(e.standard, { plain: true }) },
                { key: 'a', header: 'Actual ₹', num: true, render: (e) => formatMoney(e.actual, { plain: true }) },
                { key: 'v', header: 'Variance ₹', num: true, render: (e) => <span className={e.variance > 0n ? 'r' : e.variance < 0n ? 'g' : undefined}>{formatMoney(e.variance, { plain: true, signed: true })}</span> },
                { key: 'p', header: 'Variance %', num: true, render: (e) => (e.percent === null ? (e.actual ? <span className="r">No standard</span> : '—') : <span className={e.percent > 0 ? 'r' : e.percent < 0 ? 'g' : undefined}>{`${e.percent > 0 ? '+' : ''}${e.percent}%`}</span>) },
                { key: 'pp', header: 'Actual per piece ₹', num: true, render: (e) => formatMoney(perPiece(e.actual), { plain: true }) },
              ]}
              footer={
                <tr>
                  <td><b>Total</b></td>
                  <td className="n"><b>{formatMoney(vs.total.standard, { plain: true })}</b></td>
                  <td className="n"><b>{formatMoney(vs.total.actual, { plain: true })}</b></td>
                  <td className={`n ${vs.total.variance > 0n ? 'r' : 'g'}`}><b>{formatMoney(vs.total.variance, { plain: true, signed: true })}</b></td>
                  <td className={`n ${vs.total.variance > 0n ? 'r' : 'g'}`}><b>{vs.total.percent === null ? '—' : `${vs.total.percent > 0 ? '+' : ''}${vs.total.percent}%`}</b></td>
                  <td className="n"><b>{formatMoney(perPiece(vs.total.actual), { plain: true })}</b></td>
                </tr>
              }
            />
          ) : null}
          {c && vs && (toPaise(c.breakdown.scrap) ?? 0n) > 0n && (
            <div className="sub" style={{ marginTop: 8 }}>Scrap and rework recorded on this job: {formatMoney(c.breakdown.scrap)}.</div>
          )}
          {c && !vs && (
            <Table
              rowKey={(e) => e.key}
              rows={ELEMENTS.map((e) => ({ ...e, v: toPaise(c.breakdown[e.key]) ?? 0n }))}
              columns={[
                { key: 'e', header: 'Element', render: (e) => <b>{e.label}</b> },
                { key: 'a', header: 'Actual ₹', num: true, render: (e) => formatMoney(e.v, { plain: true }) },
                { key: 'p', header: 'Per piece ₹', num: true, render: (e) => formatMoney(perPiece(e.v), { plain: true }) },
                { key: 's', header: 'Share', num: true, render: (e) => `${pctOf(e.v, act)}%` },
              ]}
              footer={
                <tr>
                  <td><b>Total</b> <span className="m">(standard {formatMoney(std, { plain: true })})</span></td>
                  <td className="n"><b>{formatMoney(act, { plain: true })}</b></td>
                  <td className="n"><b>{formatMoney(perPiece(act), { plain: true })}</b></td>
                  <td className={`n ${variance > 0n ? 'r' : 'g'}`}><b>{formatMoney(variance, { plain: true, signed: true })}</b></td>
                </tr>
              }
            />
          )}
          <div className="ct" style={{ marginTop: 16 }}>
            <span>Payables</span>
            <Link href="/purchase">Payment plan</Link>
          </div>
          <Table
            rowKey={(p) => p.bill_id}
            rows={payRows}
            empty={<EmptyState title="No open vendor bills" />}
            columns={[
              { key: 'v', header: 'Vendor', render: (p) => <><b>{p.vendor}</b> {p.msme && <Pill tone="b">MSME</Pill>}</> },
              { key: 'a', header: 'Amount', num: true, render: (p) => formatMoney(p.open_paise, { compact: true }) },
              { key: 'd', header: 'Due', render: (p) => formatDayMonth(p.due_date) },
              { key: 'f', header: 'Flag', render: (p) => (p.days_overdue > 0 ? <Pill tone="r">{`Overdue ${p.days_overdue} days`}</Pill> : p.msme && p.days_to_due <= 10 ? <Pill tone="r">{`MSME limit in ${p.days_to_due} days`}</Pill> : p.msme ? <Pill tone="g">Within limit</Pill> : <Pill tone="n">Normal terms</Pill>) },
            ]}
          />
        </Card>
        <Card flex={2}>
          <CardTitle>Where the money went</CardTitle>
          {c &&
            ELEMENTS.map((e) => {
              const v = toPaise(c.breakdown[e.key]) ?? 0n;
              const share = pctOf(v, act);
              return (
                <div key={e.key} style={{ marginBottom: 10 }}>
                  <div className="li" style={{ border: 'none', padding: '0 0 4px' }}>
                    <span>{e.label}</span>
                    <b>{share}% of actual</b>
                  </div>
                  <ProgressBar percent={share} label={`${e.label} share`} />
                </div>
              );
            })}
          <div className="ct" style={{ marginTop: 16 }}>Receivables ageing</div>
          {(recv.data ?? []).length === 0 && <EmptyState title="No open receivables" />}
          {BUCKETS.filter((b) => ageing.has(b.key)).map((b) => {
            const x = ageing.get(b.key)!;
            return <ListItem key={b.key} title={b.label} subtitle={`${x.n} invoice${x.n === 1 ? '' : 's'}${b.tone === 'r' ? ' · reminders running' : ''}`} right={<b className={b.tone}>{formatMoney(x.sum, { compact: true })}</b>} />;
          })}
          {[...ageing.keys()].filter((k) => !BUCKETS.some((b) => b.key === k)).map((k) => (
            <ListItem key={k} title={humanize(k)} right={<b>{formatMoney(ageing.get(k)!.sum, { compact: true })}</b>} />
          ))}
          {wo && <div className="sub" style={{ marginTop: 10 }}>Work order planned {formatDate(wo.planned_start)} to {formatDate(wo.planned_end)}.</div>}
        </Card>
      </Row>
    </>
  );
}
