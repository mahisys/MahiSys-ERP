'use client';
import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button, Card, CardTitle, EmptyState, KpiCard, PageHeader, Pill, Row, Table, Tabs, formatDate, formatDayMonth, formatLakh, formatMoney, humanize, toPaise, useToast } from '@mahisys/ui';
import { useApi } from '@/lib/hooks';
import { entityHref } from '@/lib/links';

interface TbRow { account_id: string; code: string; name: string; group_id: string; group_code: string; group_name: string; nature: string; opening_paise: string; debit_paise: string; credit_paise: string; closing_paise: string }
interface Tb { rows: TbRow[]; totals: { debit: string; credit: string }; balanced: boolean }
interface PlLine { account_id: string; code: string; name: string; group: string; amount_paise: string }
interface PlPeriod { from: string; to: string; directIncome: PlLine[]; directExpense: PlLine[]; grossProfit_paise: string; indirectIncome: PlLine[]; indirectExpense: PlLine[]; netProfit_paise: string }
interface BsGroup { group: string; amount_paise: string; accounts: { account_id: string; code: string; name: string; amount_paise: string }[] }
interface Bs { asOf: string; assets: BsGroup[]; liabilities: BsGroup[]; equity: BsGroup[]; totalAssets_paise: string; totalLiabilitiesAndEquity_paise: string; balanced: boolean }
interface Chart { groups: { id: string; name: string }[]; accounts: { id: string; code: string; name: string; is_bank: boolean; key: string | null; group_id: string }[] }
interface LedgerRes { opening_paise: string; closing_paise: string; rows: { id: string; doc_date: string; debit_paise: string; credit_paise: string; running_paise: string; source_type: string | null; source_id: string | null; voucher: { doc_no: string; voucher_type: string; narration: string | null } }[] }
interface Voucher { id: string; doc_no: string; doc_date: string; voucher_type: string; narration: string | null; source_type: string | null; source_id: string | null; lines: { debit_paise: string; credit_paise: string }[] }

type Tab = 'gl' | 'tb' | 'pl' | 'bs' | 'day';

const big = (v: string | null | undefined) => toPaise(v) ?? 0n;
const drcr = (p: bigint) => `${formatLakh(p < 0n ? -p : p, 2)} ${p < 0n ? 'Cr' : p > 0n ? 'Dr' : ''}`.trim();

function LedgerCard({ accountId, name, flex = 2 }: { accountId: string | null; name: string; flex?: 1 | 2 | 3 }) {
  const l = useApi<LedgerRes>(accountId ? `/accounts/ledger/${accountId}` : null);
  return (
    <Card flex={flex}>
      <CardTitle>{`Ledger · ${name}`}</CardTitle>
      <Table
        rowKey={(r) => r.id}
        rows={l.data?.rows ?? []}
        empty={<EmptyState title={l.isLoading ? 'Loading…' : accountId ? 'No entries this year' : 'Pick a ledger'} />}
        columns={[
          { key: 'd', header: 'Date', render: (r) => formatDayMonth(r.doc_date) },
          { key: 'v', header: 'Voucher', render: (r) => { const h = entityHref(r.source_type, r.source_id); const t = `${humanize(r.voucher.voucher_type)} ${r.voucher.doc_no}`; return h ? <Link className="link" href={h} title={r.voucher.narration ?? undefined}>{t}</Link> : <span title={r.voucher.narration ?? undefined}>{t}</span>; } },
          { key: 'dr', header: 'Debit', num: true, render: (r) => (big(r.debit_paise) ? formatLakh(r.debit_paise, 2) : '') },
          { key: 'cr', header: 'Credit', num: true, render: (r) => (big(r.credit_paise) ? formatLakh(r.credit_paise, 2) : '') },
          { key: 'b', header: 'Balance', num: true, render: (r) => drcr(big(r.running_paise)) },
        ]}
      />
      <div className="note pb" style={{ marginTop: 10 }}>Figures in ₹ lakh. Click any voucher to open the document behind it.</div>
    </Card>
  );
}

function BalanceSheetMini({ bs }: { bs?: Bs }) {
  if (!bs) return <Card><EmptyState title="Loading…" /></Card>;
  const side = (groups: BsGroup[], total: string, label: string) => (
    <div style={{ flex: 1, minWidth: 0 }}>
      {groups.map((g) => (
        <div className="li" key={g.group}>
          <div>
            <b>{g.group}</b>
            <small>{g.accounts.slice(0, 2).map((a) => a.name).join(', ') || '—'}</small>
          </div>
          <b>{formatLakh(g.amount_paise)}</b>
        </div>
      ))}
      <div className="li">
        <b>{label}</b>
        <b>{formatLakh(total)}</b>
      </div>
    </div>
  );
  return (
    <Card>
      <div className="ct">
        <span>Balance sheet</span>
        {bs.balanced ? <Pill tone="g">Balanced</Pill> : <Pill tone="r">Not balanced</Pill>}
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        {side([...bs.equity, ...bs.liabilities], bs.totalLiabilitiesAndEquity_paise, 'Total liabilities')}
        {side(bs.assets, bs.totalAssets_paise, 'Total assets')}
      </div>
    </Card>
  );
}

export default function AccountsPage() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('tb');
  const [expand, setExpand] = useState(false);
  const [acct, setAcct] = useState<string | null>(null);
  const tb = useApi<Tb>('/accounts/trial-balance');
  const pl = useApi<{ current: PlPeriod; previous: PlPeriod }>('/accounts/profit-loss');
  const bs = useApi<Bs>('/accounts/balance-sheet');
  const chart = useApi<Chart>('/accounts/chart');
  const day = useApi<Voucher[]>(tab === 'day' ? '/accounts/day-book' : null);

  const rows = tb.data?.rows ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; closing: bigint; accounts: TbRow[] }>();
    for (const r of rows) {
      const g = m.get(r.group_id) ?? { id: r.group_id, name: r.group_name, closing: 0n, accounts: [] };
      g.closing += big(r.closing_paise);
      g.accounts.push(r);
      m.set(r.group_id, g);
    }
    return [...m.values()].filter((g) => g.closing !== 0n || g.accounts.some((a) => big(a.debit_paise) || big(a.credit_paise)));
  }, [rows]);
  const totDr = groups.reduce((s, g) => s + (expand ? g.accounts.reduce((a, r) => a + (big(r.closing_paise) > 0n ? big(r.closing_paise) : 0n), 0n) : g.closing > 0n ? g.closing : 0n), 0n);
  const totCr = groups.reduce((s, g) => s + (expand ? g.accounts.reduce((a, r) => a + (big(r.closing_paise) < 0n ? -big(r.closing_paise) : 0n), 0n) : g.closing < 0n ? -g.closing : 0n), 0n);

  const bankIds = new Set((chart.data?.accounts ?? []).filter((a) => a.is_bank || /cash/i.test(a.name)).map((a) => a.id));
  const cash = rows.filter((r) => bankIds.has(r.account_id)).reduce((s, r) => s + big(r.closing_paise), 0n);
  const recv = rows.filter((r) => /debtor|receivable/i.test(r.group_name)).reduce((s, r) => s + big(r.closing_paise), 0n);
  const pay = -rows.filter((r) => /creditor|payable/i.test(r.group_name)).reduce((s, r) => s + big(r.closing_paise), 0n);
  const sales = (pl.data?.current.directIncome ?? []).reduce((s, l) => s + big(l.amount_paise), 0n);
  const profit = big(pl.data?.current.netProfit_paise);
  const defaultAcct = (chart.data?.accounts ?? []).find((a) => a.key === 'receivable_control' || /receivable/i.test(a.name))?.id ?? rows[0]?.account_id ?? null;
  const ledgerId = acct ?? defaultAcct;
  const ledgerName = (chart.data?.accounts ?? []).find((a) => a.id === ledgerId)?.name ?? '—';
  const fy = pl.data ? `${formatDate(pl.data.current.from)} to ${formatDate(pl.data.current.to)}` : '';

  const exportTb = () => {
    const csv = ['Group,Ledger,Debit (₹),Credit (₹)', ...rows.map((r) => { const c = big(r.closing_paise); return `"${r.group_name}","${r.name}",${c > 0n ? formatMoney(c, { plain: true, decimals: 2 }).replace(/,/g, '') : ''},${c < 0n ? formatMoney(-c, { plain: true, decimals: 2 }).replace(/,/g, '') : ''}`; })].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'trial-balance.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Trial balance exported', 'ok');
  };

  const plSection = (title: string, cur: PlLine[], prev: PlLine[]) => (
    <>
      <tr><td colSpan={3}><b>{title}</b></td></tr>
      {cur.filter((l) => big(l.amount_paise) !== 0n || big(prev.find((p) => p.account_id === l.account_id)?.amount_paise) !== 0n).map((l) => (
        <tr key={l.account_id}>
          <td style={{ paddingLeft: 24 }}>{l.name}</td>
          <td className="n">{formatLakh(l.amount_paise, 2)}</td>
          <td className="n m">{formatLakh(prev.find((p) => p.account_id === l.account_id)?.amount_paise ?? '0', 2)}</td>
        </tr>
      ))}
    </>
  );

  return (
    <>
      <PageHeader
        title={`Accounts · ${{ gl: 'General ledger', tb: 'Trial balance', pl: 'Profit and loss', bs: 'Balance sheet', day: 'Day book' }[tab]}`}
        sub={`${fy} · figures in ₹ lakh · every voucher posted from its source document`}
        actions={
          <>
            <Button onClick={() => setTab('day')}>Day book</Button>
            <Button onClick={exportTb}>Export to Excel</Button>
          </>
        }
      />
      <Row>
        <KpiCard label="Cash and bank" value={formatMoney(cash, { compact: true })} tone="g" note={`${bankIds.size} account${bankIds.size === 1 ? '' : 's'}`} />
        <KpiCard label="Receivables" value={formatMoney(recv, { compact: true })} tone="a" note="Customer control account" />
        <KpiCard label="Payables" value={formatMoney(pay, { compact: true })} tone="b" note="Vendor control account" />
        <KpiCard label="Profit, this year" value={formatMoney(profit, { compact: true })} tone={profit >= 0n ? 'g' : 'r'} note={sales ? `${(Number((profit * 1000n) / sales) / 10).toFixed(1)}% of sales` : 'No sales yet'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'gl', label: 'General ledger' }, { key: 'tb', label: 'Trial balance' }, { key: 'pl', label: 'Profit and loss' }, { key: 'bs', label: 'Balance sheet' }, { key: 'day', label: 'Day book' }]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        {tab === 'tb' && (
          <Card flex={3}>
            <CardTitle action={expand ? 'Collapse to groups' : 'Expand to ledgers'} onAction={() => setExpand((x) => !x)}>{`Trial balance — by ${expand ? 'ledger' : 'group'}`}</CardTitle>
            <div className="tw">
              <table>
                <thead><tr><th>{expand ? 'Ledger' : 'Group'}</th><th className="n">Debit</th><th className="n">Credit</th></tr></thead>
                <tbody>
                  {groups.map((g) => (
                    <Fragment key={g.id}>
                      {!expand ? (
                        <tr className="click" onClick={() => { setExpand(true); }}>
                          <td><b>{g.name}</b></td>
                          <td className="n">{g.closing > 0n ? formatLakh(g.closing) : ''}</td>
                          <td className="n">{g.closing < 0n ? formatLakh(-g.closing) : ''}</td>
                        </tr>
                      ) : (
                        g.accounts.map((a) => { const c = big(a.closing_paise); return (
                          <tr key={a.account_id} className={`click${ledgerId === a.account_id ? ' sel' : ''}`} onClick={() => setAcct(a.account_id)}>
                            <td><b>{a.name}</b> <span className="m" style={{ fontSize: 12.5 }}>· {g.name}</span></td>
                            <td className="n">{c > 0n ? formatLakh(c, 2) : ''}</td>
                            <td className="n">{c < 0n ? formatLakh(-c, 2) : ''}</td>
                          </tr>
                        ); })
                      )}
                    </Fragment>
                  ))}
                  <tr>
                    <td><b style={{ fontSize: 15 }}>Total</b> {tb.data && (tb.data.balanced ? <Pill tone="g">Balanced</Pill> : <Pill tone="r">Not balanced</Pill>)}</td>
                    <td className="n"><b style={{ fontSize: 15 }}>{formatLakh(totDr, expand ? 2 : 1)}</b></td>
                    <td className="n"><b style={{ fontSize: 15 }}>{formatLakh(totCr, expand ? 2 : 1)}</b></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        )}
        {tab === 'gl' && (
          <>
            <Card flex={1} style={{ minWidth: 260 }}>
              <CardTitle>Ledgers</CardTitle>
              {(chart.data?.accounts ?? []).filter((a) => rows.some((r) => r.account_id === a.id && (big(r.debit_paise) || big(r.credit_paise)))).map((a) => (
                <div key={a.id} className="li" style={{ cursor: 'pointer', fontWeight: ledgerId === a.id ? 700 : 400 }} onClick={() => setAcct(a.id)}>
                  <span>{a.code} · {a.name}</span>
                  <span className="m">{drcr(big(rows.find((r) => r.account_id === a.id)?.closing_paise))}</span>
                </div>
              ))}
            </Card>
            <LedgerCard accountId={ledgerId} name={ledgerName} flex={3} />
          </>
        )}
        {tab === 'pl' && (
          <Card flex={3}>
            <CardTitle>{`Profit and loss · ${fy}`}</CardTitle>
            {pl.data ? (
              <div className="tw">
                <table>
                  <thead><tr><th>Account</th><th className="n">This period</th><th className="n">Previous period</th></tr></thead>
                  <tbody>
                    {plSection('Income from operations', pl.data.current.directIncome, pl.data.previous.directIncome)}
                    {plSection('Direct expenses', pl.data.current.directExpense, pl.data.previous.directExpense)}
                    <tr><td><b>Gross profit</b></td><td className="n"><b>{formatLakh(pl.data.current.grossProfit_paise, 2)}</b></td><td className="n m">{formatLakh(pl.data.previous.grossProfit_paise, 2)}</td></tr>
                    {plSection('Other income', pl.data.current.indirectIncome, pl.data.previous.indirectIncome)}
                    {plSection('Indirect expenses', pl.data.current.indirectExpense, pl.data.previous.indirectExpense)}
                    <tr><td><b style={{ fontSize: 15 }}>Net profit</b></td><td className="n"><b style={{ fontSize: 15 }} className={profit < 0n ? 'r' : 'g'}>{formatLakh(pl.data.current.netProfit_paise, 2)}</b></td><td className="n m">{formatLakh(pl.data.previous.netProfit_paise, 2)}</td></tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="Loading…" />
            )}
          </Card>
        )}
        {tab === 'bs' && (
          <Card flex={3}>
            <div className="ct"><span>{`Balance sheet as on ${formatDate(bs.data?.asOf)}`}</span>{bs.data && (bs.data.balanced ? <Pill tone="g">Balanced</Pill> : <Pill tone="r">Not balanced</Pill>)}</div>
            {bs.data && (
              <div className="tw">
                <table>
                  <tbody>
                    {([['Equity and liabilities', [...bs.data.equity, ...bs.data.liabilities], bs.data.totalLiabilitiesAndEquity_paise], ['Assets', bs.data.assets, bs.data.totalAssets_paise]] as [string, BsGroup[], string][]).map(([title, gs, total]) => (
                      <Fragment key={title}>
                        <tr><th colSpan={2}>{title}</th></tr>
                        {gs.map((g) => (
                          <Fragment key={g.group}>
                            <tr><td><b>{g.group}</b></td><td className="n"><b>{formatLakh(g.amount_paise, 2)}</b></td></tr>
                            {g.accounts.map((a) => (
                              <tr key={a.account_id} className="click" onClick={() => { setAcct(a.account_id); setTab('gl'); }}>
                                <td style={{ paddingLeft: 24 }}>{a.name}</td>
                                <td className="n m">{formatLakh(a.amount_paise, 2)}</td>
                              </tr>
                            ))}
                          </Fragment>
                        ))}
                        <tr><td><b style={{ fontSize: 15 }}>Total</b></td><td className="n"><b style={{ fontSize: 15 }}>{formatLakh(total, 2)}</b></td></tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
        {tab === 'day' && (
          <Card flex={3}>
            <CardTitle>Day book</CardTitle>
            <Table
              rowKey={(v) => v.id}
              rows={day.data ?? []}
              empty={<EmptyState title={day.isLoading ? 'Loading…' : 'No vouchers'} />}
              columns={[
                { key: 'd', header: 'Date', render: (v) => formatDayMonth(v.doc_date) },
                { key: 'n', header: 'Voucher', render: (v) => { const h = entityHref(v.source_type, v.source_id); return h ? <Link className="link" href={h}>{v.doc_no}</Link> : <b>{v.doc_no}</b>; } },
                { key: 't', header: 'Type', render: (v) => humanize(v.voucher_type) },
                { key: 'x', header: 'Narration', render: (v) => v.narration ?? '—' },
                { key: 'a', header: 'Amount', num: true, render: (v) => formatLakh(v.lines.reduce((s, l) => s + big(l.debit_paise), 0n), 2) },
              ]}
            />
          </Card>
        )}
        {tab !== 'gl' && (
          <div className="f2" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            <BalanceSheetMini bs={bs.data} />
            <LedgerCard accountId={ledgerId} name={ledgerName} flex={1} />
          </div>
        )}
      </Row>
    </>
  );
}
