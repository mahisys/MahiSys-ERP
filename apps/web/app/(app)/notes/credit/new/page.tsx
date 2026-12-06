'use client';
/**
 * New credit note against a tax invoice (document page pattern, SPEC §13.3):
 * header, lines table with quantities still returnable, side panel with what happens to the
 * goods, reason and the GST preview. Saving posts the sales return and requests the IRN (CRN).
 */
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, Table, formatDate, formatMoney, formatQty, unitLabel } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useMe } from '@/lib/hooks';
import { parseQty, parseRate, previewNote } from '@/lib/notes';

interface SrcLine { invoice_line_id: string; item_id: string; description: string; hsn: string; uom: string; qty: number; rate_paise: string; gst_percent: number; credited_qty: number; returnable_qty: number }
interface Source {
  invoice: { id: string; doc_no: string; doc_date: string; doc_type: string; status: string; customer_name: string; total_paise: string; open_paise: string; inter_state: boolean; supplier_state: string; place_of_supply: string; einvoice_status: string };
  lines: SrcLine[];
  credit_notes: { id: string; doc_no: string; doc_date: string; total_paise: string; reason: string | null }[];
}
interface InvRow { id: string; doc_no: string; doc_date: string; customer_name?: string | null; total_paise: string; status: string }
interface SaveResult { credit_note: { id: string; doc_no: string }; einvoice: { status: string } }

type ReturnTo = 'qc_hold' | 'rejected' | 'none';
const RETURN: { key: ReturnTo; label: string; help: string }[] = [
  { key: 'qc_hold', label: 'Goods back · inspect', help: 'Returned goods go to QC hold; an inspection decides if they are usable.' },
  { key: 'rejected', label: 'Goods back · rejected', help: 'Returned goods go straight to the rejected store.' },
  { key: 'none', label: 'No goods · rate credit', help: 'Price or commercial credit only; stock does not move.' },
];

function NewCreditNote() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const [invoiceId, setInvoiceId] = useState(params.get('invoice') ?? '');
  const invoices = useApi<Paged<InvRow>>('/dispatch/invoices', { pageSize: 200, sort: '-doc_date', filter: JSON.stringify({ doc_type: 'INV', status: 'saved' }) });
  const src = useApi<Source>(invoiceId ? `/finance/credit-notes/source/${invoiceId}` : null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [rate, setRate] = useState<Record<string, string>>({});
  const [returnTo, setReturnTo] = useState<ReturnTo>('qc_hold');
  const [reason, setReason] = useState('');
  const [docDate, setDocDate] = useState(istToday());
  useEffect(() => { setQty({}); setRate({}); }, [invoiceId]);

  const lines = src.data?.lines ?? [];
  const rateCredit = returnTo === 'none';
  const inputs = lines.map((l) => {
    const q = parseQty(qty[l.invoice_line_id] ?? '');
    const r = parseRate(rate[l.invoice_line_id] ?? '') ?? BigInt(l.rate_paise);
    return { l, q, r, over: !rateCredit && q > l.returnable_qty + 1e-9, badRate: !!rate[l.invoice_line_id]?.trim() && parseRate(rate[l.invoice_line_id]) === null };
  });
  const preview = useMemo(
    () => (src.data ? previewNote(inputs.map((x) => ({ qty: x.q, ratePaise: x.r, gstPercent: x.l.gst_percent })), { interState: src.data.invoice.inter_state, roundToRupee: true, supplierState: src.data.invoice.supplier_state, placeOfSupply: src.data.invoice.place_of_supply }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [src.data, JSON.stringify(qty), JSON.stringify(rate)],
  );
  const chosen = inputs.filter((x) => x.q > 0);
  const errors = [
    !chosen.length && 'Enter a quantity on at least one line.',
    inputs.some((x) => x.over) && 'A quantity is more than can still be returned on that line.',
    inputs.some((x) => x.badRate) && 'A rate is not a valid amount.',
    reason.trim().length < 3 && 'Give a reason (at least 3 characters).',
  ].filter(Boolean) as string[];

  const save = useAction<void, SaveResult>(() => '/finance/credit-notes', {
    body: () => ({
      invoice_id: invoiceId, doc_date: docDate, reason: reason.trim(), return_to: returnTo,
      lines: chosen.map((x) => ({ invoice_line_id: x.l.invoice_line_id, qty: x.q, ...(rate[x.l.invoice_line_id]?.trim() ? { rate_paise: x.r.toString() } : {}) })),
    }),
    invalidate: ['/dispatch', '/finance', '/accounts', '/gst'],
    success: (r) => `${r.credit_note.doc_no} saved${r.einvoice.status === 'generated' ? ' with IRN' : r.einvoice.status === 'not_applicable' ? '' : ' · IRN pending'}.`,
  });

  if (me.data && !can(me.data, 'credit_note', 'create')) return <EmptyState title="You cannot raise credit notes">Ask an accountant or the accounts head.</EmptyState>;
  const inv = src.data?.invoice;

  return (
    <>
      <DocHeader
        icon="CRN"
        title={inv ? `New credit note · against ${inv.doc_no}` : 'New credit note'}
        sub={inv ? `${inv.customer_name} · invoice dated ${formatDate(inv.doc_date)} · ${inv.inter_state ? 'inter-state (IGST)' : 'intra-state (CGST + SGST)'}` : 'Choose the tax invoice the credit is against'}
        pills={inv ? <><Pill tone="b">Invoice {formatMoney(inv.total_paise, { compact: true })}</Pill><Pill tone={BigInt(inv.open_paise) > 0n ? 'a' : 'g'}>{BigInt(inv.open_paise) > 0n ? `${formatMoney(inv.open_paise, { compact: true })} unpaid` : 'Fully paid'}</Pill></> : undefined}
        actions={
          <>
            <Button onClick={() => router.push('/notes')}>Cancel</Button>
            <Button variant="primary" disabled={!inv || errors.length > 0 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => router.push(`/einvoice/${r.credit_note.id}`) })}>
              {save.isPending ? 'Saving…' : 'Save and get IRN'}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Field label="Invoice" id="cn-inv">
            <Select id="cn-inv" value={invoiceId} onChange={setInvoiceId} placeholder="Choose an invoice…" options={(invoices.data?.data ?? []).map((i) => ({ value: i.id, label: `${i.doc_no} · ${i.customer_name ?? ''} · ${formatMoney(i.total_paise)} · ${formatDate(i.doc_date)}` }))} />
          </Field>
          {!invoiceId ? (
            <EmptyState title="No invoice chosen">Pick the invoice above. Its lines appear here with the quantity that can still be returned.</EmptyState>
          ) : src.error ? (
            <EmptyState title="Could not load the invoice">{(src.error as Error).message}</EmptyState>
          ) : !src.data ? (
            <EmptyState title="Loading…" />
          ) : (
            <>
              <CardTitle>Lines to credit</CardTitle>
              <Table
                rowKey={(x) => x.l.invoice_line_id}
                rows={inputs}
                columns={[
                  { key: 'i', header: 'Item', render: (x) => <><b>{x.l.description}</b><small style={{ display: 'block', color: '#6B7499' }}>HSN {x.l.hsn} · GST {x.l.gst_percent}%</small></> },
                  { key: 'b', header: 'Invoiced', num: true, render: (x) => formatQty(x.l.qty, x.l.uom) },
                  { key: 'c', header: 'Already credited', num: true, render: (x) => (x.l.credited_qty ? formatQty(x.l.credited_qty, x.l.uom) : '—') },
                  {
                    key: 'q', header: rateCredit ? 'Qty for credit' : 'Return qty', num: true,
                    render: (x) => (
                      <input className="inp" style={{ width: 96, marginLeft: 'auto', textAlign: 'right', borderColor: x.over ? '#E0364C' : undefined }} inputMode="decimal" aria-label={`Quantity for ${x.l.description}`} placeholder={rateCredit ? formatQty(x.l.qty) : `max ${formatQty(x.l.returnable_qty)}`}
                        value={qty[x.l.invoice_line_id] ?? ''} onChange={(e) => setQty({ ...qty, [x.l.invoice_line_id]: e.target.value })} />
                    ),
                  },
                  {
                    key: 'r', header: 'Rate ₹', num: true,
                    render: (x) => (
                      <input className="inp" style={{ width: 104, marginLeft: 'auto', textAlign: 'right', borderColor: x.badRate ? '#E0364C' : undefined }} inputMode="decimal" aria-label={`Rate for ${x.l.description}`} placeholder={formatMoney(x.l.rate_paise, { plain: true })}
                        value={rate[x.l.invoice_line_id] ?? ''} onChange={(e) => setRate({ ...rate, [x.l.invoice_line_id]: e.target.value })} />
                    ),
                  },
                  { key: 't', header: 'Taxable ₹', num: true, render: (x) => (x.q ? formatMoney(preview?.lines[inputs.indexOf(x)]?.taxablePaise ?? 0n, { plain: true }) : '—') },
                ]}
              />
              <div className="sub" style={{ marginTop: 8 }}>
                {rateCredit ? 'For a rate credit, enter the quantity the difference applies to and the credit rate per unit.' : `Leave the rate blank to credit at the invoice rate. Quantities are in ${unitLabel(lines[0]?.uom ?? 'NOS')}.`}
              </div>
              {(src.data.credit_notes.length > 0) && (
                <>
                  <div className="ct" style={{ marginTop: 16 }}>Earlier credit notes on this invoice</div>
                  {src.data.credit_notes.map((n) => (
                    <div key={n.id} className="li" style={{ cursor: 'pointer' }} onClick={() => router.push(`/einvoice/${n.id}`)}>
                      <span><b>{n.doc_no}</b><small>{formatDate(n.doc_date)}{n.reason ? ` · ${n.reason}` : ''}</small></span>
                      <span>{formatMoney(n.total_paise)}</span>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </Card>
        <div className="f2" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <Card>
            <CardTitle>What happens to the goods</CardTitle>
            <div className="seg" role="radiogroup" aria-label="What happens to the goods" style={{ flexWrap: 'wrap' }}>
              {RETURN.map((r) => (
                <button key={r.key} role="radio" aria-checked={returnTo === r.key} className={returnTo === r.key ? 'on' : ''} onClick={() => setReturnTo(r.key)}>{r.label}</button>
              ))}
            </div>
            <div className="sub" style={{ marginTop: 8 }}>{RETURN.find((r) => r.key === returnTo)!.help}</div>
            <div style={{ marginTop: 14 }}>
              <Field label="Reason (printed on the credit note)" id="cn-reason"><input id="cn-reason" className="inp" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Damaged in transit" maxLength={200} /></Field>
              <Field label="Credit note date" id="cn-date"><input id="cn-date" className="inp" type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} /></Field>
            </div>
          </Card>
          <Card>
            <CardTitle>Credit note value</CardTitle>
            {preview && inv ? (
              <>
                <FieldBox label="Taxable value">{formatMoney(preview.taxablePaise)}</FieldBox>
                {inv.inter_state ? <FieldBox label="IGST">{formatMoney(preview.igstPaise)}</FieldBox> : <><FieldBox label="CGST">{formatMoney(preview.cgstPaise)}</FieldBox><FieldBox label="SGST">{formatMoney(preview.sgstPaise)}</FieldBox></>}
                {preview.roundOffPaise !== 0n && <FieldBox label="Round off">{formatMoney(preview.roundOffPaise, { decimals: 2 })}</FieldBox>}
                <FieldBox label="Credit note total" style={{ marginBottom: 8 }}><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(preview.totalPaise)}</span></FieldBox>
                <div className="sub">
                  {preview.totalPaise > 0n && (BigInt(inv.open_paise) >= preview.totalPaise ? `Set off against ${inv.doc_no}; the unpaid amount drops to ${formatMoney(BigInt(inv.open_paise) - preview.totalPaise)}.` : BigInt(inv.open_paise) > 0n ? `${formatMoney(inv.open_paise)} is set off against ${inv.doc_no}; ${formatMoney(preview.totalPaise - BigInt(inv.open_paise))} stays as credit for the customer.` : 'The invoice is already paid, so the full amount stays as credit for the customer.')}
                </div>
              </>
            ) : (
              <EmptyState title="Choose an invoice to see the value" />
            )}
            {errors.length > 0 && inv && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
            <div className="note pc" style={{ marginTop: 10 }}>Saving posts the sales return to the ledger{returnTo !== 'none' ? ', brings the goods back into stock at their cost' : ''} and requests the IRN for this credit note.</div>
          </Card>
        </div>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewCreditNote />
    </Suspense>
  );
}
