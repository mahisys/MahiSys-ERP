'use client';
/** Vendor bill: amounts, the three-way match line by line, release of a held bill, and payment. */
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Modal, Pill, Row, StatusPill, Table, formatDate, formatMoney, formatQty, humanize } from '@mahisys/ui';
import { Field } from '@/components/Field';
import { can, useAction, useApi, useMe } from '@/lib/hooks';

interface MatchLine { lineKey: string; status: string; issues: string[]; poQty?: number; grnQty: number; billQty: number; poRatePaise?: string; billRatePaise: string }
interface BillLine { id: string; grn_line_id: string | null; po_line_id: string | null; item_id: string; item_code?: string | null; item_name?: string | null; qty: string; rate_paise: string; gst_percent: string }
interface Bill {
  id: string; doc_no: string; doc_date: string; plant_id: string; vendor_id: string; vendor_name?: string | null; vendor_invoice_no: string; vendor_invoice_date: string; acceptance_date: string;
  po_id: string | null; taxable_paise: string; cgst_paise: string; sgst_paise: string; igst_paise: string; tds_paise: string; total_paise: string; paid_paise: string; due_date: string;
  match_status: string; match_result: { lines?: MatchLine[]; overall?: string }; status: string; kind: string; lines: BillLine[];
}

const ISSUE: Record<string, string> = { matched: 'Matches', qty_mismatch: 'Billed more than accepted', rate_mismatch: 'Rate differs from PO', missing_grn: 'Goods not accepted yet', missing_po: 'No PO line' };

function Release({ bill, open, onClose }: { bill: Bill; open: boolean; onClose: () => void }) {
  const [note, setNote] = useState('');
  const save = useAction<void>(() => `/purchase/bills/${bill.id}/release`, { body: () => ({ note: note.trim() }), invalidate: ['/purchase', '/finance'], success: `Bill ${bill.doc_no} released for payment.` });
  return (
    <Modal open={open} title={`Release ${bill.doc_no}`} onClose={onClose} actions={<Button variant="primary" disabled={note.trim().length < 3 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>{save.isPending ? 'Saving…' : 'Release for payment'}</Button>}>
      <div className="note pa" style={{ marginBottom: 10 }}>The bill does not match the PO or GRN. Releasing books it as entered. Say why the difference is accepted.</div>
      <Field label="Reason" id="rel-n"><input id="rel-n" className="inp" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Rate revised by email from vendor, approved by owner" /></Field>
    </Modal>
  );
}

export default function BillPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const me = useMe();
  const [rel, setRel] = useState(false);
  const q = useApi<Bill>(`/purchase/bills/${id}`);
  if (q.error) return <EmptyState title="Could not open this bill">{(q.error as Error).message}</EmptyState>;
  if (!q.data) return <EmptyState title="Loading…" />;
  const b = q.data;
  const open = BigInt(b.total_paise) - BigInt(b.tds_paise) - BigInt(b.paid_paise);
  const match = b.match_result?.lines ?? [];
  const rows = b.lines.map((l) => ({ l, m: match.find((x) => x.lineKey === l.grn_line_id) }));
  const canPay = can(me.data, 'payment', 'create') && b.kind !== 'debit_note' && ['booked', 'partially_paid'].includes(b.status) && open > 0n;
  const inter = BigInt(b.igst_paise) > 0n;
  return (
    <>
      <DocHeader
        icon="BILL"
        title={`Vendor bill ${b.doc_no}`}
        sub={[b.vendor_name, `their invoice ${b.vendor_invoice_no} of ${formatDate(b.vendor_invoice_date)}`, `due ${formatDate(b.due_date)}`].filter(Boolean).join(' · ')}
        pills={
          <>
            <StatusPill status={b.status} label={b.status === 'on_hold' ? 'On hold' : humanize(b.status)} />
            <Pill tone={b.match_status === 'matched' ? 'g' : 'r'}>{b.match_status === 'matched' ? (b.match_result?.overall === 'mismatch' ? 'Released after mismatch' : 'PO · GRN · bill match') : 'Mismatch · on hold'}</Pill>
            {open > 0n && b.status !== 'on_hold' && <Pill tone="a">{`${formatMoney(open, { compact: true })} to pay`}</Pill>}
            {open <= 0n && <Pill tone="g">Fully paid</Pill>}
          </>
        }
        actions={
          <>
            {b.po_id && can(me.data, 'purchase_order', 'view') && <Button onClick={() => router.push(`/purchase/orders/${b.po_id}`)}>Open PO</Button>}
            {b.match_status === 'matched' && b.kind !== 'debit_note' && can(me.data, 'vendor_bill', 'create') && <Button onClick={() => router.push(`/notes/debit/new?bill=${b.id}`)}>Debit note</Button>}
            {b.status === 'on_hold' && can(me.data, 'vendor_bill', 'approve') && <Button onClick={() => setRel(true)}>Release</Button>}
            {canPay && <Button variant="primary" onClick={() => router.push(`/purchase/payments/new?vendor=${b.vendor_id}&bill=${b.id}`)}>Pay this bill</Button>}
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>Three-way match</CardTitle>
          <Table
            rowKey={(x) => x.l.id}
            rows={rows}
            columns={[
              { key: 'i', header: 'Item', render: (x) => <div style={{ minWidth: 150 }}><b>{x.l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{x.l.item_name}</small></div> },
              { key: 'po', header: 'PO qty', num: true, render: (x) => (x.m?.poQty !== undefined ? formatQty(x.m.poQty) : '—') },
              { key: 'g', header: 'Accepted', num: true, render: (x) => (x.m ? formatQty(x.m.grnQty) : '—') },
              { key: 'b', header: 'Billed', num: true, render: (x) => formatQty(x.l.qty) },
              { key: 'pr', header: 'PO rate ₹', num: true, render: (x) => (x.m?.poRatePaise ? formatMoney(x.m.poRatePaise, { plain: true }) : '—') },
              { key: 'br', header: 'Bill rate ₹', num: true, render: (x) => formatMoney(x.l.rate_paise, { plain: true }) },
              { key: 's', header: 'Result', render: (x) => (x.m ? <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{(x.m.issues.length ? x.m.issues : ['matched']).map((i) => <Pill key={i} tone={i === 'matched' ? 'g' : 'r'}>{ISSUE[i] ?? humanize(i)}</Pill>)}</span> : '—') },
            ]}
          />
          {b.status === 'on_hold' && <div className="note pr" style={{ marginTop: 10 }}>On hold: nothing is posted and the bill cannot be paid until {can(me.data, 'vendor_bill', 'approve') ? 'you release it' : 'an approver releases it'}, or the vendor sends a corrected invoice.</div>}
        </Card>
        <Card flex={2}>
          <CardTitle>Amounts</CardTitle>
          <FieldBox label="Taxable value">{formatMoney(b.taxable_paise)}</FieldBox>
          {inter ? <FieldBox label="IGST">{formatMoney(b.igst_paise)}</FieldBox> : <><FieldBox label="CGST">{formatMoney(b.cgst_paise)}</FieldBox><FieldBox label="SGST">{formatMoney(b.sgst_paise)}</FieldBox></>}
          <FieldBox label="Bill total"><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(b.total_paise)}</span></FieldBox>
          {BigInt(b.tds_paise) > 0n && <FieldBox label="TDS deducted">{formatMoney(b.tds_paise)}</FieldBox>}
          <FieldBox label="Paid so far">{formatMoney(b.paid_paise)}</FieldBox>
          <FieldBox label="Still to pay">{formatMoney(open > 0n ? open : 0n)}</FieldBox>
        </Card>
      </Row>
      {rel && <Release bill={b} open={rel} onClose={() => setRel(false)} />}
    </>
  );
}
