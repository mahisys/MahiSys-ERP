'use client';
import { useMemo, useState } from 'react';
import { rupeesToPaise } from '@mahisys/domain';
import { Button, Card, CardTitle, EmptyState, Modal, Pill, Table, formatDate, formatDayMonth, formatMoney } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';

export interface ChartData { groups: { id: string; name: string; nature?: string }[]; accounts: { id: string; code: string; name: string; is_bank: boolean; key: string | null; group_id: string }[] }

const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', columnGap: 10 } as const;
const ACCOUNTS = ['/accounts', '/finance', '/dispatch', '/dashboard'];

/** Paise for a rupee amount typed by a user: 0n for blank, null when not a valid amount. */
export function amountPaise(s: string): bigint | null {
  const t = s.replace(/,/g, '').trim();
  if (!t) return 0n;
  try {
    const p = rupeesToPaise(t);
    return p >= 0n ? p : null;
  } catch {
    return null;
  }
}

const big = (v: string | number | bigint | null | undefined) => BigInt(v ?? 0);
/** 12345n → "123.45" (for pre-filling an amount box). */
export const rupeeText = (p: bigint) => `${p / 100n}.${(p % 100n).toString().padStart(2, '0')}`;

/* ───────── New bank account ───────── */
export function NewBankAccount({ open, onClose }: { open: boolean; onClose: () => void }) {
  const empty = { bank_name: '', account_no: '', ifsc: '' };
  const [f, setF] = useState(empty);
  const ifscOk = /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(f.ifsc.trim());
  const save = useAction<void>(() => '/accounts/banks', {
    body: () => ({ bank_name: f.bank_name.trim(), account_no: f.account_no.trim(), ifsc: f.ifsc.trim().toUpperCase() }),
    invalidate: ['/accounts'],
    success: 'Bank account added. You can now record receipts and payments against it.',
  });
  return (
    <Modal open={open} title="Add a bank account" onClose={onClose} actions={<Button variant="primary" disabled={f.bank_name.trim().length < 2 || f.account_no.trim().length < 4 || !ifscOk || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setF(empty); onClose(); } })}>Save bank account</Button>}>
      <Field label="Bank name" id="ba-n"><input id="ba-n" className="inp" value={f.bank_name} onChange={(e) => setF({ ...f, bank_name: e.target.value })} placeholder="HDFC Bank" /></Field>
      <div style={grid}>
        <Field label="Account number" id="ba-a"><input id="ba-a" className="inp" inputMode="numeric" value={f.account_no} onChange={(e) => setF({ ...f, account_no: e.target.value })} /></Field>
        <Field label="IFSC" id="ba-i"><input id="ba-i" className="inp" value={f.ifsc} onChange={(e) => setF({ ...f, ifsc: e.target.value })} placeholder="HDFC0001234" /></Field>
      </div>
      {f.ifsc && !ifscOk && <div className="note pr">IFSC is 11 characters: 4 letters, a zero, then 6 letters or digits.</div>}
      <div className="note pb">Only the last four digits of the account number are kept.</div>
    </Modal>
  );
}

/* ───────── New ledger account ───────── */
export function NewLedgerAccount({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chart = useApi<ChartData>('/accounts/chart');
  const [f, setF] = useState({ code: '', name: '', group_id: '', is_bank: false });
  const save = useAction<void>(() => '/accounts/ledger-accounts', {
    body: () => ({ code: f.code.trim(), name: f.name.trim(), group_id: f.group_id, is_bank: f.is_bank }),
    invalidate: ['/accounts'],
    success: 'Ledger account added.',
  });
  const dup = (chart.data?.accounts ?? []).some((a) => a.code.toLowerCase() === f.code.trim().toLowerCase());
  return (
    <Modal open={open} title="New ledger account" onClose={onClose} actions={<Button variant="primary" disabled={!f.code.trim() || !f.name.trim() || !f.group_id || dup || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setF({ code: '', name: '', group_id: '', is_bank: false }); onClose(); } })}>Save account</Button>}>
      <div style={grid}>
        <Field label="Code" id="la-c"><input id="la-c" className="inp" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="4110" /></Field>
        <Field label="Name" id="la-n"><input id="la-n" className="inp" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Electricity" /></Field>
      </div>
      {dup && <div className="note pr" style={{ marginBottom: 10 }}>That code is already used by another account.</div>}
      <Field label="Group" id="la-g"><Select id="la-g" value={f.group_id} onChange={(v) => setF({ ...f, group_id: v })} options={(chart.data?.groups ?? []).map((g) => ({ value: g.id, label: g.name }))} /></Field>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={f.is_bank} onChange={(e) => setF({ ...f, is_bank: e.target.checked })} /> This is a bank account
      </label>
    </Modal>
  );
}

/* ───────── Journal / voucher entry ───────── */
interface VLine { account_id: string; debit: string; credit: string }

export function NewVoucher({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chart = useApi<ChartData>('/accounts/chart');
  const blank = (): VLine => ({ account_id: '', debit: '', credit: '' });
  const [f, setF] = useState({ voucher_type: 'journal', doc_date: istToday(), narration: '' });
  const [lines, setLines] = useState<VLine[]>([blank(), blank()]);
  const set = (i: number, patch: Partial<VLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const parsed = lines.map((l) => ({ ...l, dr: amountPaise(l.debit), cr: amountPaise(l.credit) }));
  const bad = parsed.some((l) => l.dr === null || l.cr === null || (l.dr! > 0n && l.cr! > 0n));
  const used = parsed.filter((l) => l.account_id && ((l.dr ?? 0n) > 0n || (l.cr ?? 0n) > 0n));
  const dr = parsed.reduce((s, l) => s + (l.dr ?? 0n), 0n);
  const cr = parsed.reduce((s, l) => s + (l.cr ?? 0n), 0n);
  const halfFilled = parsed.some((l) => !l.account_id && ((l.dr ?? 0n) > 0n || (l.cr ?? 0n) > 0n));
  const ok = !bad && !halfFilled && used.length >= 2 && dr > 0n && dr === cr;
  const accounts = (chart.data?.accounts ?? []).map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }));
  const save = useAction<void, { doc_no: string }>(() => '/accounts/vouchers', {
    body: () => ({ voucher_type: f.voucher_type, doc_date: f.doc_date, narration: f.narration.trim() || undefined, lines: used.map((l) => ({ account_id: l.account_id, debit_paise: (l.dr ?? 0n).toString(), credit_paise: (l.cr ?? 0n).toString() })) }),
    invalidate: ['/accounts'],
    success: (v) => `Voucher ${v.doc_no} posted.`,
  });
  return (
    <Modal open={open} title="New voucher" onClose={onClose} actions={<Button variant="primary" disabled={!ok || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setLines([blank(), blank()]); setF({ ...f, narration: '' }); onClose(); } })}>Post voucher</Button>}>
      <div style={grid}>
        <Field label="Type" id="v-t"><Select id="v-t" value={f.voucher_type} onChange={(v) => setF({ ...f, voucher_type: v || 'journal' })} options={[{ value: 'journal', label: 'Journal' }, { value: 'payment', label: 'Payment' }, { value: 'receipt', label: 'Receipt' }, { value: 'contra', label: 'Contra (bank / cash transfer)' }]} /></Field>
        <Field label="Date" id="v-d"><input id="v-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
      </div>
      <Field label="Narration" id="v-n"><input id="v-n" className="inp" value={f.narration} onChange={(e) => setF({ ...f, narration: e.target.value })} placeholder="What this entry is for" /></Field>
      {lines.map((l, i) => (
        <div key={i} style={{ paddingTop: 8, borderTop: '1px solid #EEF1F8' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <b>Line {i + 1}</b>
            {lines.length > 2 && <button className="link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}
          </div>
          <Field label="Account" id={`v-a-${i}`}><Select id={`v-a-${i}`} value={l.account_id} onChange={(v) => set(i, { account_id: v })} options={accounts} /></Field>
          <div style={grid}>
            <Field label="Debit ₹" id={`v-dr-${i}`}><input id={`v-dr-${i}`} className="inp" inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></Field>
            <Field label="Credit ₹" id={`v-cr-${i}`}><input id={`v-cr-${i}`} className="inp" inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></Field>
          </div>
        </div>
      ))}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Button small onClick={() => setLines([...lines, blank()])}>+ Add line</Button>
        <span>
          Debit <b>{formatMoney(dr, { decimals: 2 })}</b> · Credit <b>{formatMoney(cr, { decimals: 2 })}</b>{' '}
          {dr === cr && dr > 0n ? <Pill tone="g">Balanced</Pill> : <Pill tone="r">{dr === cr ? 'Enter amounts' : `Difference ${formatMoney(dr > cr ? dr - cr : cr - dr, { decimals: 2 })}`}</Pill>}
        </span>
      </div>
      {bad && <div className="note pr" style={{ marginTop: 10 }}>Check the amounts: each line takes a debit or a credit, not both.</div>}
    </Modal>
  );
}

/* ───────── Reverse a voucher ───────── */
export function ReverseVoucher({ voucher, onClose }: { voucher: { id: string; doc_no: string } | null; onClose: () => void }) {
  const [f, setF] = useState({ doc_date: istToday(), reason: '' });
  const go = useAction<void, { doc_no: string }>(() => `/accounts/vouchers/${voucher!.id}/reverse`, {
    body: () => ({ doc_date: f.doc_date, reason: f.reason.trim() }),
    invalidate: ['/accounts'],
    success: (r) => `Voucher ${voucher?.doc_no} reversed by ${r.doc_no}.`,
  });
  if (!voucher) return null;
  return (
    <Modal open title={`Reverse voucher ${voucher.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={f.reason.trim().length < 3 || go.isPending} onClick={() => go.mutate(undefined, { onSuccess: onClose })}>Reverse voucher</Button>}>
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>A new voucher with debit and credit swapped is posted on the date below. The original stays in the books, marked reversed.</div>
      <Field label="Reversal date" id="rv-d"><input id="rv-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
      <Field label="Reason" id="rv-r"><input id="rv-r" className="inp" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Wrong account used" /></Field>
    </Modal>
  );
}

/* ───────── Accounting periods ───────── */
interface Period { id: string; start_date: string; end_date: string; locked: boolean; locked_at: string | null }

export function PeriodsCard() {
  const me = useMe();
  const periods = useApi<Period[]>('/accounts/periods');
  const [confirm, setConfirm] = useState<Period | null>(null);
  const lock = useAction<string>((id) => `/accounts/periods/${id}/lock`, { body: () => ({}), invalidate: ['/accounts/periods'], success: 'Period locked. No more entries can be dated in it.' });
  const canLock = can(me.data, 'accounting_period', 'approve');
  const today = istToday();
  const rows = [...(periods.data ?? [])].reverse();
  const label = (p: Period) => `${formatDate(p.start_date)} to ${formatDate(p.end_date)}`;
  return (
    <Card flex={3}>
      <CardTitle>Accounting periods</CardTitle>
      <Table
        rowKey={(p) => p.id}
        rows={rows}
        empty={<EmptyState title={periods.isLoading ? 'Loading…' : 'No periods set up'} />}
        columns={[
          { key: 'p', header: 'Period', render: (p) => <b>{label(p)}</b> },
          { key: 's', header: 'Status', render: (p) => (p.locked ? <Pill tone="n">{`Locked${p.locked_at ? ` ${formatDayMonth(p.locked_at)}` : ''}`}</Pill> : p.start_date.slice(0, 10) > today ? <Pill tone="b">Future</Pill> : <Pill tone="g">Open</Pill>) },
          { key: 'a', header: '', render: (p) => (!p.locked && canLock && p.end_date.slice(0, 10) < today ? <Button small onClick={() => setConfirm(p)}>Lock</Button> : null) },
        ]}
      />
      <div className="note" style={{ marginTop: 10 }}>{canLock ? 'Lock a month once its books are closed and GST returns are filed.' : 'Only the accounts head or owner can lock a period.'}</div>
      <Modal open={!!confirm} title="Lock this period?" onClose={() => setConfirm(null)} actions={<Button variant="primary" disabled={lock.isPending} onClick={() => lock.mutate(confirm!.id, { onSuccess: () => setConfirm(null) })}>Lock period</Button>}>
        {confirm && <div>{`${label(confirm)}: after locking, no voucher can be posted or reversed with a date in this period.`}</div>}
      </Modal>
    </Card>
  );
}

/* ───────── Bank reconciliation: manual match ───────── */
export interface BrsBook { id: string; voucher: string; date: string; amount_paise: string; narration: string | null }
export interface BrsBank { id: string; date: string; description: string | null; amount_paise: string }

export function MatchLine({ bankId, line, candidates, onClose }: { bankId: string; line: BrsBank | null; candidates: BrsBook[]; onClose: () => void }) {
  const [pick, setPick] = useState('');
  const [showAll, setShowAll] = useState(false);
  const match = useAction<void>(() => `/accounts/banks/${bankId}/match`, { body: () => ({ statement_line_id: line!.id, voucher_line_id: pick }), invalidate: ['/accounts/banks'], success: 'Matched.' });
  if (!line) return null;
  const same = candidates.filter((c) => big(c.amount_paise) === big(line.amount_paise));
  const rows = showAll ? candidates : same;
  return (
    <Modal open title="Match a bank statement line" onClose={onClose} actions={<Button variant="primary" disabled={!pick || match.isPending} onClick={() => match.mutate(undefined, { onSuccess: onClose })}>Match</Button>}>
      <div className="fld" style={{ marginBottom: 12 }}><small>{`${formatDayMonth(line.date)} · ${line.description ?? 'No description'}`}</small><b>{formatMoney(line.amount_paise, { decimals: 2 })}</b></div>
      <div className="ct">{showAll ? 'All entries in books not yet in the bank' : 'Entries in books with the same amount'}</div>
      {rows.length === 0 && <EmptyState title="No matching entry in the books">Post the receipt or payment first, then match it here.</EmptyState>}
      {rows.map((c) => (
        <label key={c.id} className="li" style={{ cursor: 'pointer' }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
            <input type="radio" name="match" checked={pick === c.id} onChange={() => setPick(c.id)} />
            <span style={{ minWidth: 0 }}><b>{c.voucher}</b> <small>{`${formatDayMonth(c.date)}${c.narration ? ` · ${c.narration}` : ''}`}</small></span>
          </span>
          <b>{formatMoney(c.amount_paise, { decimals: 2 })}</b>
        </label>
      ))}
      {!showAll && candidates.length > same.length && <button className="link" style={{ marginTop: 8 }} onClick={() => setShowAll(true)}>Show all unmatched entries</button>}
      {showAll && <div className="note" style={{ marginTop: 8 }}>Only an entry with exactly the same amount can be matched.</div>}
    </Modal>
  );
}

/* ───────── Customer receipt with allocation ───────── */
interface OpenInvoice { id: string; doc_no: string; doc_date: string; due_date: string; total_paise: string; received_paise: string }

export function CustomerReceipt({ open, onClose }: { open: boolean; onClose: () => void }) {
  const customers = useLookup('customer');
  const chart = useApi<ChartData>('/accounts/chart');
  const [f, setF] = useState({ customer_id: '', bank_ledger_id: '', doc_date: istToday(), reference: '', amount: '', tds: '' });
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const inv = useApi<Paged<OpenInvoice>>(f.customer_id ? '/dispatch/invoices' : null, { pageSize: 500, sort: 'due_date', filter: JSON.stringify({ customer_id: f.customer_id, status: 'saved', doc_type: 'INV' }) });
  const open_ = useMemo(() => (inv.data?.data ?? []).map((i) => ({ ...i, open: big(i.total_paise) - big(i.received_paise) })).filter((i) => i.open > 0n), [inv.data]);
  const banks = (chart.data?.accounts ?? []).filter((a) => a.is_bank || a.key === 'cash' || /cash/i.test(a.name));
  const allocP = open_.map((i) => ({ ...i, amt: amountPaise(alloc[i.id] ?? '') }));
  const badAlloc = allocP.some((i) => i.amt === null || i.amt > i.open);
  const gross = allocP.reduce((s, i) => s + (i.amt ?? 0n), 0n);
  const tds = amountPaise(f.tds);
  const ok = !!f.customer_id && !!f.bank_ledger_id && !!f.doc_date && !badAlloc && gross > 0n && tds !== null && tds <= gross;

  /** Spread the amount typed over the invoices, oldest due first. */
  const autoAllocate = (amount: string) => {
    let left = amountPaise(amount) ?? 0n;
    const next: Record<string, string> = {};
    for (const i of open_) {
      const take = left > i.open ? i.open : left;
      if (take > 0n) next[i.id] = rupeeText(take);
      left -= take;
    }
    setAlloc(next);
  };

  const save = useAction<void, { doc_no: string }>(() => '/finance/receipts', {
    body: () => ({ customer_id: f.customer_id, bank_ledger_id: f.bank_ledger_id, doc_date: f.doc_date, reference: f.reference.trim() || undefined, tds_paise: tds && tds > 0n ? tds.toString() : undefined, allocations: allocP.filter((i) => (i.amt ?? 0n) > 0n).map((i) => ({ invoice_id: i.id, amount_paise: i.amt!.toString() })) }),
    invalidate: ACCOUNTS,
    success: (r) => `Receipt ${r.doc_no} saved and set against the invoices.`,
  });
  const reset = () => { setF({ customer_id: '', bank_ledger_id: f.bank_ledger_id, doc_date: istToday(), reference: '', amount: '', tds: '' }); setAlloc({}); };

  return (
    <Modal open={open} title="Record customer receipt" onClose={onClose} actions={<Button variant="primary" disabled={!ok || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { reset(); onClose(); } })}>Save receipt</Button>}>
      <Field label="Customer" id="rc-c"><Select id="rc-c" value={f.customer_id} onChange={(v) => { setF({ ...f, customer_id: v, amount: '' }); setAlloc({}); }} options={customers.rows.map((c) => ({ value: c.id, label: c.name }))} /></Field>
      <div style={grid}>
        <Field label="Received into" id="rc-b"><Select id="rc-b" value={f.bank_ledger_id} onChange={(v) => setF({ ...f, bank_ledger_id: v })} options={banks.map((a) => ({ value: a.id, label: a.name }))} /></Field>
        <Field label="Date" id="rc-d"><input id="rc-d" className="inp" type="date" value={f.doc_date} onChange={(e) => setF({ ...f, doc_date: e.target.value })} /></Field>
      </div>
      <div style={grid}>
        <Field label="UTR / cheque no." id="rc-r"><input id="rc-r" className="inp" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Amount settled ₹" id="rc-a"><input id="rc-a" className="inp" inputMode="decimal" value={f.amount} onChange={(e) => { setF({ ...f, amount: e.target.value }); autoAllocate(e.target.value); }} placeholder="incl. TDS" /></Field>
        <Field label="TDS deducted ₹" id="rc-t"><input id="rc-t" className="inp" inputMode="decimal" value={f.tds} onChange={(e) => setF({ ...f, tds: e.target.value })} placeholder="0" /></Field>
      </div>
      {f.customer_id && (
        <>
          <div className="ct">Open invoices</div>
          {open_.length === 0 && <EmptyState title={inv.isLoading ? 'Loading…' : 'No open invoices for this customer'} />}
          {allocP.map((i) => (
            <div key={i.id} className="li" style={{ gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <b>{i.doc_no}</b>
                <small>{`Due ${formatDayMonth(i.due_date)} · open ${formatMoney(i.open, { decimals: 2 })}`}</small>
              </div>
              <input aria-label={`Amount against ${i.doc_no}`} className="inp" style={{ width: 120, flexShrink: 0, borderColor: i.amt === null || (i.amt ?? 0n) > i.open ? '#D92D20' : undefined }} inputMode="decimal" value={alloc[i.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [i.id]: e.target.value })} placeholder="0" />
            </div>
          ))}
          <div style={{ marginTop: 10 }}>
            Set against invoices <b>{formatMoney(gross, { decimals: 2 })}</b>
            {tds && tds > 0n ? <> · TDS {formatMoney(tds, { decimals: 2 })} · into bank <b>{formatMoney(gross - tds, { decimals: 2 })}</b></> : null}
          </div>
          {badAlloc && <div className="note pr" style={{ marginTop: 8 }}>An amount is more than what is open on that invoice.</div>}
          {tds !== null && tds > gross && <div className="note pr" style={{ marginTop: 8 }}>TDS cannot be more than the amount settled.</div>}
        </>
      )}
    </Modal>
  );
}

