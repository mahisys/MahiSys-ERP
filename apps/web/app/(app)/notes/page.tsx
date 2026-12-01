'use client';
/**
 * Credit and debit notes (SPEC §8.1, §8.11, §8.12): list page pattern — KPI row, tabs,
 * list cards. Credit notes open in the e-invoice view (they carry their own IRN);
 * debit notes open their document page.
 */
import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, KpiCard, PageHeader, Pill, Row, Tabs, formatDate, formatMoney, type Column } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import type { Paged } from '@/lib/api';
import { can, istToday, useApi, useMe } from '@/lib/hooks';
import type { DocRow } from '@/lib/types';
import { irnTone } from './shared';

interface CreditNote extends DocRow { customer_id: string; total_paise: string; received_paise: string; einvoice_status: string; source_id: string | null; custom?: { reason?: string; return_to?: string } }
interface DebitNote extends DocRow { vendor_id: string; total_paise: string; paid_paise: string; vendor_invoice_no: string; custom?: { reason?: string } }

type Tab = 'credit' | 'debit';
const RETURN_LABEL: Record<string, string> = { qc_hold: 'Goods back · QC hold', rejected: 'Goods back · rejected', none: 'No goods · rate credit' };

function NotesPage() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'debit' ? 'debit' : 'credit');
  const month = istToday().slice(0, 7);
  const crnFilter = { doc_type: 'CRN' };
  const dbnFilter = { kind: 'debit_note' };
  const crns = useApi<Paged<CreditNote>>('/dispatch/invoices', { pageSize: 500, sort: '-doc_date', filter: JSON.stringify(crnFilter) });
  const dbns = useApi<Paged<DebitNote>>('/purchase/bills', { pageSize: 500, sort: '-doc_date', filter: JSON.stringify(dbnFilter) });

  const k = useMemo(() => {
    const c = crns.data?.data ?? [];
    const d = dbns.data?.data ?? [];
    const cm = c.filter((x) => x.doc_date.slice(0, 7) === month && x.status === 'saved');
    const dm = d.filter((x) => x.doc_date.slice(0, 7) === month);
    return {
      crnMonth: cm.reduce((s, x) => s + BigInt(x.total_paise), 0n), crnCount: cm.length,
      dbnMonth: dm.reduce((s, x) => s + BigInt(x.total_paise), 0n), dbnCount: dm.length,
      custCredit: c.filter((x) => x.status === 'saved').reduce((s, x) => s + BigInt(x.total_paise) - BigInt(x.received_paise), 0n),
      vendCredit: d.reduce((s, x) => s + BigInt(x.total_paise) - BigInt(x.paid_paise), 0n),
      noIrn: c.filter((x) => x.status === 'saved' && x.einvoice_status !== 'generated' && x.einvoice_status !== 'not_applicable').length,
    };
  }, [crns.data, dbns.data, month]);

  const crnCols: Column<CreditNote>[] = [
    { key: 'n', header: 'Credit note', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'c', header: 'Customer', sort: 'customer_id', render: (r) => r.customer_name ?? '—' },
    { key: 'r', header: 'Reason', render: (r) => r.custom?.reason ?? '—' },
    { key: 'g', header: 'Goods', render: (r) => (r.custom?.return_to ? RETURN_LABEL[r.custom.return_to] ?? r.custom.return_to : '—') },
    { key: 'v', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'i', header: 'IRN', sort: 'einvoice_status', render: (r) => { const t = irnTone(r.einvoice_status); return <Pill tone={t.tone}>{t.label}</Pill>; } },
    { key: 's', header: 'Adjusted', render: (r) => (BigInt(r.received_paise) >= BigInt(r.total_paise) ? <Pill tone="g">Against invoice</Pill> : <Pill tone="a">Open credit {formatMoney(BigInt(r.total_paise) - BigInt(r.received_paise), { compact: true })}</Pill>) },
  ];
  const dbnCols: Column<DebitNote>[] = [
    { key: 'n', header: 'Debit note', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'v', header: 'Vendor', sort: 'vendor_id', render: (r) => r.vendor_name ?? '—' },
    { key: 'a', header: 'Against', render: (r) => r.vendor_invoice_no.replace(/^DN against /, '') },
    { key: 'r', header: 'Reason', render: (r) => r.custom?.reason ?? '—' },
    { key: 't', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 's', header: 'Adjusted', render: (r) => (BigInt(r.paid_paise) >= BigInt(r.total_paise) ? <Pill tone="g">Against bill</Pill> : <Pill tone="a">Open credit {formatMoney(BigInt(r.total_paise) - BigInt(r.paid_paise), { compact: true })}</Pill>) },
  ];

  return (
    <>
      <PageHeader
        title="Credit and debit notes"
        sub="Sales returns and rate credits to customers · purchase returns and claims on vendors"
        actions={
          <>
            {can(me.data, 'vendor_bill', 'create') && <Button onClick={() => router.push('/notes/debit/new')}>New debit note</Button>}
            {can(me.data, 'credit_note', 'create') && <Button variant="primary" onClick={() => router.push('/notes/credit/new')}>New credit note</Button>}
          </>
        }
      />
      <Row>
        <KpiCard label="Credit notes this month" value={formatMoney(k.crnMonth, { compact: true })} tone="b" note={`${k.crnCount} note${k.crnCount === 1 ? '' : 's'} to customers`} />
        <KpiCard label="Debit notes this month" value={formatMoney(k.dbnMonth, { compact: true })} tone="b" note={`${k.dbnCount} note${k.dbnCount === 1 ? '' : 's'} to vendors`} />
        <KpiCard label="Credit owed to customers" value={formatMoney(k.custCredit, { compact: true })} tone={k.custCredit > 0n ? 'a' : 'g'} note={k.custCredit > 0n ? 'Not yet set off against an invoice' : 'All set off against invoices'} />
        <KpiCard label="Credit due from vendors" value={formatMoney(k.vendCredit, { compact: true })} tone={k.vendCredit > 0n ? 'a' : 'g'} note={k.noIrn ? `${k.noIrn} credit note${k.noIrn === 1 ? '' : 's'} waiting for IRN` : 'Recover in the next payment'} />
      </Row>
      <Tabs<Tab> tabs={[{ key: 'credit', label: 'Credit notes' }, { key: 'debit', label: 'Debit notes' }]} value={tab} onChange={setTab} />
      <Row>
        {tab === 'credit' ? (
          <ListCard<CreditNote> title="Credit notes" path="/dispatch/invoices" filter={crnFilter} exportName="credit-notes" defaultSort="-doc_date" columns={crnCols} searchPlaceholder="Search credit note no." onRowClick={(r) => router.push(`/einvoice/${r.id}`)} emptyTitle="No credit notes yet" />
        ) : (
          <ListCard<DebitNote> title="Debit notes" path="/purchase/bills" filter={dbnFilter} exportName="debit-notes" defaultSort="-doc_date" columns={dbnCols} searchPlaceholder="Search debit note no." onRowClick={(r) => router.push(`/notes/debit/${r.id}`)} emptyTitle="No debit notes yet" />
        )}
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NotesPage />
    </Suspense>
  );
}

