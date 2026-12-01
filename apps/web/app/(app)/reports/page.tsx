'use client';
/**
 * Report builder (SPEC §5) on the builder page pattern: dataset palette, a canvas with the
 * report's columns, filters, grouping and the result, and a properties panel to save,
 * schedule and export.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, ListItem, PageHeader, Pill, Table, formatDate, formatMoney, formatQty, humanize, useToast } from '@mahisys/ui';
import { post, postCsv } from '@/lib/api';
import { useAction, useApi } from '@/lib/hooks';
import { Field, Select } from '@/components/Field';

interface Col { key: string; label: string; type: 'text' | 'number' | 'money' | 'date' }
interface Dataset { key: string; label: string; columns: Col[] }
type Op = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';
interface Filter { column: string; op: Op; value: string }
interface Spec { dataset: string; columns: string[]; filters?: Filter[]; group_by?: string[]; sort?: { column: string; desc?: boolean } }
interface Result { columns: Col[]; rows: Record<string, string | number | null>[]; totals: Record<string, string | number>; truncated: boolean }
interface Saved { id: string; name: string; dataset: string; config: Spec; schedule: { channel: string; to_roles: string[]; time: string } | null }

const OPS: Record<Op, string> = { eq: 'is', ne: 'is not', gt: 'more than', gte: 'at least', lt: 'less than', lte: 'at most', contains: 'contains' };
const ROLES = ['owner', 'plant_head', 'sales_head', 'purchase_head', 'accounts_head', 'production_supervisor', 'quality_head'];

function cell(c: Col, v: string | number | null | undefined) {
  if (v === null || v === undefined || v === '') return '—';
  if (c.type === 'money') return formatMoney(String(v).split('.')[0], { plain: true });
  if (c.type === 'number') return formatQty(v);
  if (c.type === 'date') return formatDate(String(v));
  return String(v);
}

export default function ReportsPage() {
  const toast = useToast();
  const datasets = useApi<Dataset[]>('/reports/datasets');
  const saved = useApi<Saved[]>('/reports');
  const [spec, setSpec] = useState<Spec>({ dataset: '', columns: [] });
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState(false);
  const [name, setName] = useState('');
  const [sched, setSched] = useState({ on: false, channel: 'whatsapp', role: 'owner', time: '08:30' });
  const ds = datasets.data?.find((d) => d.key === spec.dataset);

  useEffect(() => {
    const first = datasets.data?.[0];
    if (first && !spec.dataset) setSpec({ dataset: first.key, columns: first.columns.slice(0, 4).map((c) => c.key) });
  }, [datasets.data, spec.dataset]);

  const clean = useMemo<Spec>(() => ({ ...spec, filters: (spec.filters ?? []).filter((f) => f.column && f.value !== ''), group_by: spec.group_by?.length ? spec.group_by : undefined }), [spec]);

  async function run(s: Spec = clean) {
    if (!s.columns.length) return;
    setRunning(true);
    try {
      setResult(await post<Result>('/reports/run', s));
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setRunning(false);
    }
  }

  const save = useAction<void>(() => '/reports', {
    body: () => ({ name, spec: clean, schedule: sched.on ? { channel: sched.channel, to_roles: [sched.role], time: sched.time } : undefined }),
    invalidate: ['/reports'],
    success: sched.on ? `Saved. It goes out on ${humanize(sched.channel)} every day at ${sched.time}.` : 'Report saved.',
  });

  const pick = (key: string) => {
    const d = datasets.data?.find((x) => x.key === key);
    if (!d) return;
    setSpec({ dataset: key, columns: d.columns.slice(0, 4).map((c) => c.key) });
    setResult(null);
  };
  const toggleCol = (k: string) => setSpec((s) => ({ ...s, columns: s.columns.includes(k) ? s.columns.filter((c) => c !== k) : [...s.columns, k], sort: s.sort?.column === k ? undefined : s.sort }));
  const setFilter = (i: number, patch: Partial<Filter>) => setSpec((s) => ({ ...s, filters: (s.filters ?? []).map((f, j) => (j === i ? { ...f, ...patch } : f)) }));
  const colLabel = (k: string) => ds?.columns.find((c) => c.key === k)?.label ?? k;

  return (
    <>
      <PageHeader
        title={`Report builder${ds ? ` · ${ds.label}` : ''}`}
        sub="Pick a dataset, columns, filters and grouping; save it, schedule it to WhatsApp or email, or export to Excel"
        actions={
          <>
            <Button disabled={!result} onClick={() => postCsv('/reports/run', clean, `${spec.dataset}-report`).catch((e: Error) => toast(e.message, 'bad'))}>Export to Excel</Button>
            <Button variant="primary" disabled={!spec.columns.length || running} onClick={() => run()}>
              {running ? 'Running…' : 'Run report'}
            </Button>
          </>
        }
      />
      <div className="row" style={{ flex: 1 }}>
        <Card style={{ width: 210, flex: 'none' }}>
          <CardTitle>Datasets</CardTitle>
          {(datasets.data ?? []).map((d) => (
            <div key={d.key} className="fld pick" onClick={() => pick(d.key)} style={spec.dataset === d.key ? { borderColor: '#1800AD' } : undefined}>
              <b>{d.label}</b>
              <small style={{ marginBottom: 0 }}>{d.columns.length} columns</small>
            </div>
          ))}
          {datasets.isLoading && <EmptyState title="Loading…" />}
        </Card>
        <div className="canvas f3" style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          <div className="card blk" style={{ maxWidth: 'none', flexWrap: 'wrap', alignItems: 'flex-start', cursor: 'default' }}>
            <Pill tone="b">COLUMNS</Pill>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
              {ds?.columns.map((c) => (
                <button key={c.key} onClick={() => toggleCol(c.key)} aria-pressed={spec.columns.includes(c.key)} className={`pill ${spec.columns.includes(c.key) ? 'pb' : 'pn'}`} style={{ cursor: 'pointer', padding: '6px 12px' }}>
                  {spec.columns.includes(c.key) ? '✓ ' : '+ '}
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <div className="conn" />
          <div className="card blk" style={{ maxWidth: 'none', flexWrap: 'wrap', alignItems: 'flex-start', cursor: 'default' }}>
            <Pill tone="c">FILTER</Pill>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(spec.filters ?? []).map((f, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <select className="inp" style={{ width: 170 }} aria-label="Filter column" value={f.column} onChange={(e) => setFilter(i, { column: e.target.value })}>
                    {ds?.columns.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                  </select>
                  <select className="inp" style={{ width: 130 }} aria-label="Filter test" value={f.op} onChange={(e) => setFilter(i, { op: e.target.value as Op })}>
                    {Object.entries(OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  <input className="inp" style={{ width: 160 }} aria-label="Filter value" type={ds?.columns.find((c) => c.key === f.column)?.type === 'date' ? 'date' : 'text'} value={f.value} onChange={(e) => setFilter(i, { value: e.target.value })} />
                  <button className="link" onClick={() => setSpec((s) => ({ ...s, filters: (s.filters ?? []).filter((_, j) => j !== i) }))}>Remove</button>
                </div>
              ))}
              <button className="link" style={{ alignSelf: 'flex-start' }} disabled={!ds} onClick={() => setSpec((s) => ({ ...s, filters: [...(s.filters ?? []), { column: ds!.columns[0].key, op: 'contains', value: '' }] }))}>
                + Add a filter
              </button>
            </div>
          </div>
          <div className="conn" />
          <div className="card blk" style={{ maxWidth: 'none', flexWrap: 'wrap', cursor: 'default' }}>
            <Pill tone="a">GROUP · SORT</Pill>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select className="inp" style={{ width: 200 }} aria-label="Group by" value={spec.group_by?.[0] ?? ''} onChange={(e) => setSpec((s) => ({ ...s, group_by: e.target.value ? [e.target.value] : undefined, columns: e.target.value && !s.columns.includes(e.target.value) ? [e.target.value, ...s.columns] : s.columns }))}>
                <option value="">No grouping</option>
                {ds?.columns.filter((c) => c.type === 'text' || c.type === 'date').map((c) => <option key={c.key} value={c.key}>Group by {c.label.toLowerCase()}</option>)}
              </select>
              <select className="inp" style={{ width: 200 }} aria-label="Sort" value={spec.sort ? `${spec.sort.desc ? '-' : ''}${spec.sort.column}` : ''} onChange={(e) => setSpec((s) => ({ ...s, sort: e.target.value ? { column: e.target.value.replace(/^-/, ''), desc: e.target.value.startsWith('-') } : undefined }))}>
                <option value="">No sort</option>
                {spec.columns.flatMap((k) => [<option key={k} value={k}>{colLabel(k)} ▴</option>, <option key={`-${k}`} value={`-${k}`}>{colLabel(k)} ▾</option>])}
              </select>
            </div>
          </div>
          <div className="conn" />
          <div className="card" style={{ minWidth: 0 }}>
            <CardTitle action={result ? `${result.rows.length} row${result.rows.length === 1 ? "" : "s"}${result.truncated ? ' (first part)' : ''}` : undefined}>Result</CardTitle>
            {!result ? (
              <EmptyState title="Run the report to see the rows">Totals are added for amounts and quantities.</EmptyState>
            ) : (
              <Table
                rowKey={(r) => JSON.stringify(r)}
                rows={result.rows.slice(0, 200)}
                empty={<EmptyState title="No rows match" />}
                columns={result.columns.map((c) => ({ key: c.key, header: c.type === 'money' ? `${c.label} ₹` : c.label, num: c.type === 'money' || c.type === 'number', render: (r: Record<string, string | number | null>) => cell(c, r[c.key]) }))}
                footer={
                  Object.keys(result.totals).length ? (
                    <tr>
                      {result.columns.map((c, i) => (
                        <td key={c.key} className={c.type === 'money' || c.type === 'number' ? 'n' : undefined}>
                          <b>{c.key in result.totals ? cell(c, result.totals[c.key]) : i === 0 ? 'Total' : ''}</b>
                        </td>
                      ))}
                    </tr>
                  ) : undefined
                }
              />
            )}
          </div>
        </div>
        <Card flex={1} style={{ minWidth: 280 }}>
          <CardTitle>Save report</CardTitle>
          <Field label="Name" id="rp-n"><input id="rp-n" className="inp" value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Open receivables by customer" /></Field>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44, fontSize: 14 }}>
            <input type="checkbox" checked={sched.on} onChange={(e) => setSched({ ...sched, on: e.target.checked })} /> Send it every day
          </label>
          {sched.on && (
            <>
              <Field label="Channel" id="rp-c"><Select id="rp-c" value={sched.channel} onChange={(v) => setSched({ ...sched, channel: v })} options={[{ value: 'whatsapp', label: 'WhatsApp' }, { value: 'email', label: 'Email' }]} /></Field>
              <Field label="To role" id="rp-r"><Select id="rp-r" value={sched.role} onChange={(v) => setSched({ ...sched, role: v })} options={ROLES.map((r) => ({ value: r, label: humanize(r) }))} /></Field>
              <Field label="Time (IST)" id="rp-t"><input id="rp-t" className="inp" type="time" value={sched.time} onChange={(e) => setSched({ ...sched, time: e.target.value })} /></Field>
            </>
          )}
          <Button variant="primary" disabled={name.trim().length < 2 || !spec.columns.length || save.isPending} onClick={() => save.mutate()}>Save report</Button>
          <div className="ct" style={{ marginTop: 18 }}>Saved reports</div>
          {(saved.data ?? []).length === 0 && <EmptyState title="None saved yet" />}
          {(saved.data ?? []).map((r) => (
            <div key={r.id} style={{ cursor: 'pointer' }} onClick={() => { setSpec(r.config); setName(r.name); run(r.config); }}>
              <ListItem title={r.name} subtitle={`${datasets.data?.find((d) => d.key === r.dataset)?.label ?? r.dataset}${r.schedule ? ` · ${humanize(r.schedule.channel)} at ${r.schedule.time}` : ''}`} right={<span className="link">Run</span>} />
            </div>
          ))}
        </Card>
      </div>
    </>
  );
}
