'use client';
/**
 * New debit note to a vendor against a booked bill (document page pattern): goods going back
 * (from the rejected store by default, lot by lot) or a rate claim without goods. Saving posts
 * the purchase return and sets the amount off against the bill.
 */
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, Table, formatDate, formatMoney, formatQty } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useMe } from '@/lib/hooks';
import { parseQty, parseRate, previewNote } from '@/lib/notes';

interface SrcLine { bill_line_id: string; item_id: string; item_code: string; item_name: string; uom: string; qty: number; rate_paise: string; gst_percent: number; debited_qty: number; returnable_qty: number }
interface Source {
  bill: { id: string; doc_no: string; doc_date: string; kind: string; status: string; vendor_name: string; vendor_invoice_no: string; plant_id: string; total_paise: string; open_paise: string; inter_state: boolean };
  lines: SrcLine[];
  debit_notes: { id: string; doc_no: string; doc_date: string; total_paise: string; reason: string | null }[];
  stores: { id: string; code: string; name: string; kind: string; lots: Record<string, Lot[]> }[];
}
interface BillRow { id: string; doc_no: string; doc_date: string; vendor_name?: string | null; vendor_invoice_no: string; total_paise: string; status: string; kind: string }
interface Lot { id: string; lot_no: string; heat_no: string | null; qty: number; qc_status: string }
interface Saved { id: string; doc_no: string; total_paise: string }

function NewDebitNote() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const [billId, setBillId] = useState(params.get('bill') ?? '');
  const bills = useApi<Paged<BillRow>>('/purchase/bills', { pageSize: 200, sort: '-doc_date', filter: JSON.stringify({ kind: 'purchase' }) });
  const src = useApi<Source>(billId ? `/finance/debit-notes/source/${billId}` : null);
  const [returnGoods, setReturnGoods] = useState(true);
  const [whId, setWhId] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [rate, setRate] = useState<Record<string, string>>({});
  const [lot, setLot] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [docDate, setDocDate] = useState(istToday());
  useEffect(() => { setQty({}); setRate({}); setLot({}); }, [billId]);

  // Stores and their lots come with the bill (rejected store first, the usual source of returns).
  const plantWhs = src.data?.stores ?? [];
  useEffect(() => {
    if (plantWhs.length && !plantWhs.some((w) => w.id === whId)) setWhId(plantWhs.find((w) => w.kind === 'rejected')?.id ?? plantWhs[0].id);
  }, [plantWhs, whId]);
  useEffect(() => setLot({}), [whId]);
  const lots: Record<string, Lot[]> = plantWhs.find((w) => w.id === whId)?.lots ?? {};

  const lines = src.data?.lines ?? [];
  const inputs = lines.map((l) => {
    const q = parseQty(qty[l.bill_line_id] ?? '');
    const r = parseRate(rate[l.bill_line_id] ?? '') ?? BigInt(l.rate_paise);
    const lotQty = lot[l.bill_line_id] ? lots[l.item_id]?.find((x) => x.id === lot[l.bill_line_id])?.qty ?? 0 : null;
    return { l, q, r, over: q > l.returnable_qty + 1e-9, short: returnGoods && lotQty !== null && q > lotQty + 1e-9, badRate: !!rate[l.bill_line_id]?.trim() && parseRate(rate[l.bill_line_id]) === null };
  });
  const preview = useMemo(
    () => (src.data ? previewNote(inputs.map((x) => ({ qty: x.q, ratePaise: x.r, gstPercent: x.l.gst_percent })), { interState: src.data.bill.inter_state, roundToRupee: false }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [src.data, JSON.stringify(qty), JSON.stringify(rate)],
  );
  const chosen = inputs.filter((x) => x.q > 0);
  const errors = [
    !chosen.length && 'Enter a quantity on at least one line.',
    inputs.some((x) => x.over) && 'A quantity is more than can still be debited on that line.',
    inputs.some((x) => x.short) && 'A lot does not have that much stock in the chosen store.',
    inputs.some((x) => x.badRate) && 'A rate is not a valid amount.',
    returnGoods && !whId && 'Choose the store the goods leave from.',
    reason.trim().length < 3 && 'Give a reason (at least 3 characters).',
  ].filter(Boolean) as string[];

  const save = useAction<void, Saved>(() => '/finance/debit-notes', {
    body: () => ({
      bill_id: billId, doc_date: docDate, reason: reason.trim(), from_warehouse_id: returnGoods ? whId : undefined,
      lines: chosen.map((x) => ({ bill_line_id: x.l.bill_line_id, qty: x.q, return_goods: returnGoods, ...(returnGoods && lot[x.l.bill_line_id] ? { lot_id: lot[x.l.bill_line_id] } : {}), ...(rate[x.l.bill_line_id]?.trim() ? { rate_paise: x.r.toString() } : {}) })),
    }),
    invalidate: ['/purchase', '/finance', '/accounts', '/stores'],
    success: (r) => `${r.doc_no} saved for ${formatMoney(r.total_paise)}.`,
  });

  if (me.data && !can(me.data, 'vendor_bill', 'create')) return <EmptyState title="You cannot raise debit notes">Ask an accountant or the accounts head.</EmptyState>;
  const bill = src.data?.bill;
  const billable = (bills.data?.data ?? []).filter((b) => b.status !== 'on_hold');

  return (
    <>
      <DocHeader
        icon="DBN"
        title={bill ? `New debit note · against ${bill.doc_no}` : 'New debit note'}
        sub={bill ? `${bill.vendor_name} · their invoice ${bill.vendor_invoice_no} · billed ${formatDate(bill.doc_date)} · ${bill.inter_state ? 'IGST' : 'CGST + SGST'}` : 'Choose the vendor bill the debit is against'}
        pills={bill ? <><Pill tone="b">Bill {formatMoney(bill.total_paise, { compact: true })}</Pill><Pill tone={BigInt(bill.open_paise) > 0n ? 'a' : 'g'}>{BigInt(bill.open_paise) > 0n ? `${formatMoney(bill.open_paise, { compact: true })} still to pay` : 'Fully paid'}</Pill></> : undefined}
        actions={
          <>
            <Button onClick={() => router.push('/notes?tab=debit')}>Cancel</Button>
            <Button variant="primary" disabled={!bill || errors.length > 0 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => router.push(`/notes/debit/${r.id}`) })}>
              {save.isPending ? 'Saving…' : 'Save debit note'}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Field label="Vendor bill" id="dn-bill">
            <Select id="dn-bill" value={billId} onChange={setBillId} placeholder="Choose a bill…" options={billable.map((b) => ({ value: b.id, label: `${b.doc_no} · ${b.vendor_name ?? ''} · ${b.vendor_invoice_no} · ${formatMoney(b.total_paise)}` }))} />
          </Field>
          {!billId ? (
            <EmptyState title="No bill chosen">Pick the vendor bill above. Bills on hold for a three-way mismatch must be released first.</EmptyState>
          ) : src.error ? (
            <EmptyState title="Could not load the bill">{(src.error as Error).message}</EmptyState>
          ) : !src.data ? (
            <EmptyState title="Loading…" />
          ) : (
            <>
              <CardTitle>Lines to debit</CardTitle>
              <Table
                rowKey={(x) => x.l.bill_line_id}
                rows={inputs}
                columns={[
                  { key: 'i', header: 'Item', render: (x) => <div style={{ minWidth: 170 }}><b>{x.l.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{x.l.item_name} · GST {x.l.gst_percent}%</small></div> },
                  { key: 'b', header: 'Billed', num: true, render: (x) => formatQty(x.l.qty, x.l.uom) },
                  { key: 'd', header: 'Already debited', num: true, render: (x) => (x.l.debited_qty ? formatQty(x.l.debited_qty, x.l.uom) : '—') },
                  ...(returnGoods
                    ? [{
                        key: 'lot', header: 'Lot going back',
                        render: (x: (typeof inputs)[number]) => {
                          const opts = lots[x.l.item_id] ?? [];
                          return opts.length ? (
                            <select className="inp" style={{ minWidth: 150, borderColor: x.short ? '#E0364C' : undefined }} aria-label={`Lot for ${x.l.item_code}`} value={lot[x.l.bill_line_id] ?? ''} onChange={(e) => setLot({ ...lot, [x.l.bill_line_id]: e.target.value })}>
                              <option value="">Any lot</option>
                              {opts.map((o) => <option key={o.id} value={o.id}>{o.lot_no}{o.heat_no ? ` · ${o.heat_no}` : ''} · {formatQty(o.qty, x.l.uom)}</option>)}
                            </select>
                          ) : <span className="m">No stock here</span>;
                        },
                      }]
                    : []),
                  {
                    key: 'q', header: returnGoods ? 'Return qty' : 'Qty for claim', num: true,
                    render: (x) => (
                      <input className="inp" style={{ width: 96, marginLeft: 'auto', textAlign: 'right', borderColor: x.over || x.short ? '#E0364C' : undefined }} inputMode="decimal" aria-label={`Quantity for ${x.l.item_code}`} placeholder={`max ${formatQty(x.l.returnable_qty)}`}
                        value={qty[x.l.bill_line_id] ?? ''} onChange={(e) => setQty({ ...qty, [x.l.bill_line_id]: e.target.value })} />
                    ),
                  },
                  {
                    key: 'r', header: 'Rate ₹', num: true,
                    render: (x) => (
                      <input className="inp" style={{ width: 104, marginLeft: 'auto', textAlign: 'right', borderColor: x.badRate ? '#E0364C' : undefined }} inputMode="decimal" aria-label={`Rate for ${x.l.item_code}`} placeholder={formatMoney(x.l.rate_paise, { plain: true })}
                        value={rate[x.l.bill_line_id] ?? ''} onChange={(e) => setRate({ ...rate, [x.l.bill_line_id]: e.target.value })} />
                    ),
                  },
                  { key: 't', header: 'Taxable ₹', num: true, render: (x) => (x.q ? formatMoney(preview?.lines[inputs.indexOf(x)]?.taxablePaise ?? 0n, { plain: true }) : '—') },
                ]}
              />
              <div className="sub" style={{ marginTop: 8 }}>Leave the rate blank to debit at the billed rate. For a price claim, untick “goods go back” and enter the claim rate per unit.</div>
              {src.data.debit_notes.length > 0 && (
                <>
                  <div className="ct" style={{ marginTop: 16 }}>Earlier debit notes on this bill</div>
                  {src.data.debit_notes.map((n) => (
                    <div key={n.id} className="li" style={{ cursor: 'pointer' }} onClick={() => router.push(`/notes/debit/${n.id}`)}>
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
            <CardTitle>Goods</CardTitle>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', minHeight: 44, fontSize: 14 }}>
              <input type="checkbox" checked={returnGoods} onChange={(e) => setReturnGoods(e.target.checked)} /> Goods go back to the vendor
            </label>
            {returnGoods ? (
              <Field label="Store the goods leave from" id="dn-wh">
                <Select id="dn-wh" value={whId} onChange={setWhId} options={plantWhs.map((w) => ({ value: w.id, label: `${w.name} (${w.code})` }))} />
              </Field>
            ) : (
              <div className="sub">Price or quality claim only. Stock does not move; the full amount goes to purchase price variance.</div>
            )}
            <Field label="Reason (sent to the vendor)" id="dn-reason"><input id="dn-reason" className="inp" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Short length bars returned" maxLength={200} /></Field>
            <Field label="Debit note date" id="dn-date"><input id="dn-date" className="inp" type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} /></Field>
          </Card>
          <Card>
            <CardTitle>Debit note value</CardTitle>
            {preview && bill ? (
              <>
                <FieldBox label="Taxable value">{formatMoney(preview.taxablePaise)}</FieldBox>
                {bill.inter_state ? <FieldBox label="IGST input reversed">{formatMoney(preview.igstPaise)}</FieldBox> : <><FieldBox label="CGST input reversed">{formatMoney(preview.cgstPaise)}</FieldBox><FieldBox label="SGST input reversed">{formatMoney(preview.sgstPaise)}</FieldBox></>}
                <FieldBox label="Debit note total" style={{ marginBottom: 8 }}><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(preview.totalPaise)}</span></FieldBox>
                <div className="sub">
                  {preview.totalPaise > 0n && (BigInt(bill.open_paise) >= preview.totalPaise ? `Set off against ${bill.doc_no}; still to pay drops to ${formatMoney(BigInt(bill.open_paise) - preview.totalPaise)}.` : BigInt(bill.open_paise) > 0n ? `${formatMoney(bill.open_paise)} is set off against ${bill.doc_no}; ${formatMoney(preview.totalPaise - BigInt(bill.open_paise))} stays as credit due from the vendor.` : 'The bill is already paid, so the full amount is credit due from the vendor.')}
                </div>
              </>
            ) : (
              <EmptyState title="Choose a bill to see the value" />
            )}
            {errors.length > 0 && bill && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
            <div className="note pc" style={{ marginTop: 10 }}>Saving posts the purchase return (vendor payable down, {returnGoods ? 'stock and ' : ''}GST input reversed) and tells the vendor on WhatsApp.</div>
          </Card>
        </div>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewDebitNote />
    </Suspense>
  );
}
