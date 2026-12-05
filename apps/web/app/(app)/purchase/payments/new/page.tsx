'use client';
/** Vendor payment: choose the bank, then how much goes against each open bill (oldest due first). */
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, Table, formatDate, formatMoney } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { parseRate } from '@/lib/notes';
import { paiseToRupees } from '../../shared';

interface Bank { id: string; bank_name: string; account_no_masked: string; ledger_account_id: string }
interface OpenBill { id: string; doc_no: string; doc_date: string; vendor_invoice_no: string; due_date: string; total_paise: string; tds_paise: string; paid_paise: string; status: string; kind: string }

function NewPayment() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const vendors = useLookup('vendor');
  const billParam = params.get('bill');
  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const [bankId, setBankId] = useState('');
  const [docDate, setDocDate] = useState(istToday());
  const [ref, setRef] = useState('');
  const [amt, setAmt] = useState<Record<string, string>>({});
  const banks = useApi<Bank[]>('/accounts/banks');
  const bills = useApi<Paged<OpenBill>>(vendorId ? '/purchase/bills' : null, { pageSize: 200, sort: 'due_date', filter: JSON.stringify({ vendor_id: vendorId, status: ['booked', 'partially_paid'], kind: ['purchase', 'jobwork', 'freight'] }) });
  const open = (bills.data?.data ?? []).map((b) => ({ b, open: BigInt(b.total_paise) - BigInt(b.tds_paise) - BigInt(b.paid_paise) })).filter((x) => x.open > 0n);

  useEffect(() => { if (!bankId && banks.data?.length) setBankId(banks.data[0].ledger_account_id); }, [banks.data, bankId]);
  useEffect(() => {
    if (!bills.data) return;
    setAmt(billParam ? Object.fromEntries(open.filter((x) => x.b.id === billParam).map((x) => [x.b.id, paiseToRupees(x.open)])) : {});
  }, [bills.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = open.map((x) => {
    const raw = amt[x.b.id] ?? '';
    const p = raw.trim() ? parseRate(raw) : 0n;
    return { ...x, raw, p, bad: raw.trim() !== '' && p === null, over: p !== null && p > x.open };
  });
  const chosen = rows.filter((r) => r.p && r.p > 0n);
  const total = chosen.reduce((s, r) => s + (r.p ?? 0n), 0n);
  const errors = [
    !vendorId && 'Choose the vendor.',
    !bankId && 'Choose the bank account the money goes from.',
    rows.some((r) => r.bad) && 'An amount is not valid.',
    rows.some((r) => r.over) && 'An amount is more than is open on that bill.',
    !chosen.length && 'Enter an amount against at least one bill.',
  ].filter(Boolean) as string[];

  const save = useAction<void, { id: string; doc_no: string; amount_paise: string }>(() => '/purchase/payments', {
    body: () => ({ vendor_id: vendorId, bank_ledger_id: bankId, doc_date: docDate, reference: ref.trim() || undefined, allocations: chosen.map((r) => ({ bill_id: r.b.id, amount_paise: r.p!.toString() })) }),
    invalidate: ['/purchase', '/finance', '/accounts'],
    success: (r) => `Payment ${r.doc_no} of ${formatMoney(r.amount_paise)} recorded and set against the bills.`,
  });

  if (me.data && !can(me.data, 'payment', 'create')) return <EmptyState title="You cannot record payments">Ask an accountant.</EmptyState>;

  return (
    <>
      <DocHeader
        icon="PAY"
        title="Pay vendor"
        sub="Record money paid from the bank and set it against the vendor’s open bills. Bills on hold cannot be paid."
        actions={
          <>
            <Button onClick={() => router.back()}>Cancel</Button>
            <Button variant="primary" disabled={errors.length > 0 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => router.push(billParam ? `/purchase/bills/${billParam}` : '/purchase') })}>
              {save.isPending ? 'Saving…' : `Record payment${total ? ` of ${formatMoney(total)}` : ''}`}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Field label="Vendor" id="vp-v"><Select id="vp-v" value={vendorId} onChange={(v) => { setVendorId(v); setAmt({}); }} options={vendors.rows.map((v) => ({ value: v.id, label: `${v.name}${v.msme_category ? ' · MSME' : ''}` }))} /></Field>
          {!vendorId ? (
            <EmptyState title="No vendor chosen" />
          ) : !bills.data ? (
            <EmptyState title="Loading…" />
          ) : rows.length === 0 ? (
            <EmptyState title="Nothing to pay">This vendor has no booked bills with money open. Bills on hold must be released first.</EmptyState>
          ) : (
            <>
              <CardTitle action="Pay all" onAction={() => setAmt(Object.fromEntries(rows.map((r) => [r.b.id, paiseToRupees(r.open)])))}>Open bills</CardTitle>
              <Table
                rowKey={(r) => r.b.id}
                rows={rows}
                columns={[
                  { key: 'n', header: 'Bill', render: (r) => <div style={{ minWidth: 140 }}><b>{r.b.doc_no}</b><small style={{ display: 'block', color: '#6B7499' }}>Their invoice {r.b.vendor_invoice_no}</small></div> },
                  { key: 'd', header: 'Due', render: (r) => <span>{formatDate(r.b.due_date)} {r.b.due_date.slice(0, 10) < istToday() && <Pill tone="r">Overdue</Pill>}</span> },
                  { key: 'o', header: 'Open ₹', num: true, render: (r) => <button style={{ color: '#1800AD', fontWeight: 600 }} onClick={() => setAmt({ ...amt, [r.b.id]: paiseToRupees(r.open) })}>{formatMoney(r.open, { plain: true })}</button> },
                  { key: 'a', header: 'Pay now ₹', num: true, render: (r) => <input className="inp" style={{ width: 120, marginLeft: 'auto', textAlign: 'right', borderColor: r.bad || r.over ? '#E0364C' : undefined }} inputMode="decimal" aria-label={`Amount for ${r.b.doc_no}`} value={r.raw} onChange={(e) => setAmt({ ...amt, [r.b.id]: e.target.value })} /> },
                ]}
              />
              <div className="sub" style={{ marginTop: 8 }}>Tap an open amount to pay it in full. Open amount is after TDS.</div>
            </>
          )}
        </Card>
        <Card flex={2}>
          <CardTitle>Payment</CardTitle>
          <Field label="Paid from" id="vp-b">
            <Select id="vp-b" value={bankId} onChange={setBankId} options={(banks.data ?? []).map((b) => ({ value: b.ledger_account_id, label: `${b.bank_name} · ${b.account_no_masked}` }))} />
          </Field>
          {banks.error && <div className="note pa" style={{ marginBottom: 10 }}>Bank accounts could not be loaded: {(banks.error as Error).message}</div>}
          <Field label="Payment date" id="vp-d"><input id="vp-d" className="inp" type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} /></Field>
          <Field label="UTR / cheque no." id="vp-r"><input id="vp-r" className="inp" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="NEFT UTR" /></Field>
          <FieldBox label="Total payment"><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(total)}</span></FieldBox>
          {errors.length > 0 && vendorId && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
        </Card>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewPayment />
    </Suspense>
  );
}
