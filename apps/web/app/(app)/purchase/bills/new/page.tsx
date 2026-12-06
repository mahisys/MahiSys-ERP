'use client';
/**
 * Vendor bill entry against GRN lines (three-way match: PO rate, accepted GRN quantity, bill).
 * Lines not yet billed come from the API; quantities default to what Quality accepted and rates
 * to the PO rate. The server decides the match; the screen warns before saving.
 */
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { mulQtyRate } from '@mahisys/domain';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, Table, formatDate, formatMoney, formatQty } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { parseQty, parseRate } from '@/lib/notes';
import { Cell, Fields, paiseToRupees, qcLabel, round4, type BillableLine } from '../../shared';

interface Saved { id: string; doc_no: string; match_status: string; total_paise: string }
interface Draft { on: boolean; qty: string; rate: string }

function NewBill() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const vendors = useLookup('vendor');
  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const poFilter = params.get('po');
  const grnFilter = params.get('grn');
  const [invNo, setInvNo] = useState('');
  const [invDate, setInvDate] = useState(istToday());
  const [acceptance, setAcceptance] = useState('');
  const [docDate, setDocDate] = useState(istToday());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const src = useApi<BillableLine[]>(vendorId ? '/purchase/billable' : null, { vendor_id: vendorId });
  const rows = src.data ?? [];

  useEffect(() => {
    if (!src.data) return;
    const next: Record<string, Draft> = {};
    for (const r of src.data) {
      const free = round4(Math.max(r.accepted_qty - r.billed_qty, 0));
      const wanted = (poFilter && r.po_id === poFilter) || (grnFilter && r.grn_id === grnFilter);
      next[r.grn_line_id] = { on: !!wanted && free > 0, qty: free > 0 ? String(free) : '', rate: paiseToRupees(r.po_rate_paise ?? r.grn_rate_paise) };
    }
    setDrafts(next);
    const first = src.data.find((r) => (grnFilter && r.grn_id === grnFilter) || (poFilter && r.po_id === poFilter));
    if (first?.vendor_invoice_no && !invNo) setInvNo(first.vendor_invoice_no);
  }, [src.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setD = (id: string, p: Partial<Draft>) => setDrafts({ ...drafts, [id]: { ...drafts[id], ...p } });
  const lines = rows.map((r) => {
    const dr = drafts[r.grn_line_id] ?? { on: false, qty: '', rate: '' };
    const q = parseQty(dr.qty);
    const rate = parseRate(dr.rate);
    const free = round4(r.accepted_qty - r.billed_qty);
    const poRate = r.po_rate_paise ? BigInt(r.po_rate_paise) : null;
    const issues = [
      dr.on && r.accepted_qty <= 0 && (r.qc_status === 'hold' ? 'Not inspected yet' : 'Nothing accepted'),
      dr.on && q > free + 1e-9 && r.accepted_qty > 0 && 'More than accepted',
      dr.on && rate && poRate && rate !== poRate && 'Rate differs from PO',
      dr.on && !r.po_id && 'No PO on this receipt',
    ].filter(Boolean) as string[];
    return { r, dr, q, rate, free, issues };
  });
  const chosen = lines.filter((x) => x.dr.on);
  const plants = new Set(chosen.map((x) => x.r.plant_id));
  const taxable = chosen.reduce((s, x) => s + (x.q && x.rate ? mulQtyRate(x.q, x.rate) : 0n), 0n);
  const gst = chosen.reduce((s, x) => s + (x.q && x.rate ? (mulQtyRate(x.q, x.rate) * BigInt(Math.round((x.r.gst_percent ?? 18) * 100))) / 10000n : 0n), 0n);
  const willHold = chosen.some((x) => x.issues.length > 0);
  const errors = [
    !vendorId && 'Choose the vendor.',
    !invNo.trim() && 'Enter the vendor’s invoice number.',
    !chosen.length && 'Tick at least one received line to bill.',
    chosen.some((x) => !x.q) && 'Every ticked line needs a quantity.',
    chosen.some((x) => !x.rate) && 'Every ticked line needs a rate.',
    plants.size > 1 && 'Bill one plant’s receipts at a time.',
  ].filter(Boolean) as string[];

  const save = useAction<void, Saved>(() => '/purchase/bills', {
    body: () => ({
      plant_id: chosen[0].r.plant_id, vendor_id: vendorId, vendor_invoice_no: invNo.trim(), vendor_invoice_date: invDate, acceptance_date: acceptance || undefined, doc_date: docDate,
      lines: chosen.map((x) => ({ grn_line_id: x.r.grn_line_id, qty: x.q, rate_paise: x.rate!.toString() })),
    }),
    invalidate: ['/purchase', '/finance', '/accounts'],
    success: (r) => (r.match_status === 'matched' ? `Bill ${r.doc_no} booked. PO, GRN and bill match.` : `Bill ${r.doc_no} saved but on hold: it does not match the PO or GRN. An approver must release it before payment.`),
  });

  if (me.data && !can(me.data, 'vendor_bill', 'create')) return <EmptyState title="You cannot enter vendor bills">Ask an accountant.</EmptyState>;

  return (
    <>
      <DocHeader
        icon="BILL"
        title="Enter vendor bill"
        sub="Pick the goods received that this invoice charges for. PO rate, accepted quantity and the bill are matched when you save."
        actions={
          <>
            <Button onClick={() => router.back()}>Cancel</Button>
            <Button variant="primary" disabled={errors.length > 0 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => router.push(`/purchase/bills/${r.id}`) })}>
              {save.isPending ? 'Saving…' : 'Save bill'}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Field label="Vendor" id="vb-v"><Select id="vb-v" value={vendorId} onChange={setVendorId} options={vendors.rows.map((v) => ({ value: v.id, label: v.name }))} /></Field>
          {!vendorId ? (
            <EmptyState title="No vendor chosen" />
          ) : !src.data ? (
            <EmptyState title={src.error ? 'Could not load receipts' : 'Loading…'}>{src.error ? (src.error as Error).message : undefined}</EmptyState>
          ) : rows.length === 0 ? (
            <EmptyState title="Nothing left to bill">Every goods receipt from this vendor is already billed. The goods must be received (GRN) before the bill is entered.</EmptyState>
          ) : (
            <>
              <CardTitle>Goods received, not yet billed</CardTitle>
              <Table
                rowKey={(x) => x.r.grn_line_id}
                rows={lines}
                columns={[
                  { key: 'c', header: 'Bill', render: (x) => <input type="checkbox" aria-label={`Bill ${x.r.item_code} from ${x.r.grn_no}`} checked={x.dr.on} onChange={(e) => setD(x.r.grn_line_id, { on: e.target.checked })} style={{ width: 20, height: 20 }} /> },
                  { key: 'i', header: 'Item', render: (x) => <div style={{ minWidth: 160 }}><b>{x.r.item_code}</b><small style={{ display: 'block', color: '#6B7499' }}>{[x.r.grn_no, formatDate(x.r.grn_date), x.r.po_no, x.r.heat_no].filter(Boolean).join(' · ')}</small></div> },
                  { key: 'a', header: 'Accepted', num: true, render: (x) => <div>{formatQty(x.r.accepted_qty, x.r.uom)}{x.r.accepted_qty <= 0 && <small style={{ display: 'block', color: '#C77700' }}>{qcLabel(x.r.qc_status)}</small>}</div> },
                  { key: 'b', header: 'Billed', num: true, render: (x) => (x.r.billed_qty ? formatQty(x.r.billed_qty, x.r.uom) : '—') },
                  { key: 'q', header: 'Bill qty', num: true, render: (x) => <input className="inp" style={{ width: 92, marginLeft: 'auto', textAlign: 'right' }} inputMode="decimal" aria-label={`Bill quantity for ${x.r.item_code}`} value={x.dr.qty} onChange={(e) => setD(x.r.grn_line_id, { qty: e.target.value, on: true })} /> },
                  { key: 'r', header: 'Rate ₹', num: true, render: (x) => <div><input className="inp" style={{ width: 100, marginLeft: 'auto', textAlign: 'right' }} inputMode="decimal" aria-label={`Bill rate for ${x.r.item_code}`} value={x.dr.rate} onChange={(e) => setD(x.r.grn_line_id, { rate: e.target.value, on: true })} />{x.r.po_rate_paise && <small style={{ display: 'block', color: '#6B7499' }}>PO {formatMoney(x.r.po_rate_paise, { plain: true })}</small>}</div> },
                  { key: 'm', header: 'Match check', render: (x) => (!x.dr.on ? '—' : x.issues.length ? <Pill tone="r">{x.issues[0]}</Pill> : <Pill tone="g">Matches</Pill>) },
                ]}
              />
              <div className="sub" style={{ marginTop: 8 }}>Quantities start at what Quality accepted and rates at the PO rate. Change them to what the invoice says.</div>
            </>
          )}
        </Card>
        <Card flex={2}>
          <CardTitle>Vendor invoice</CardTitle>
          <Fields>
            <Cell w={140}><Field label="Invoice no." id="vb-n"><input id="vb-n" className="inp" value={invNo} onChange={(e) => setInvNo(e.target.value)} placeholder="HS/1182" /></Field></Cell>
            <Cell w={140}><Field label="Invoice date" id="vb-d"><input id="vb-d" className="inp" type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} /></Field></Cell>
          </Fields>
          <Fields>
            <Cell w={140}><Field label="Goods accepted on (optional)" id="vb-a"><input id="vb-a" className="inp" type="date" value={acceptance} onChange={(e) => setAcceptance(e.target.value)} /></Field></Cell>
            <Cell w={140}><Field label="Bill date" id="vb-bd"><input id="vb-bd" className="inp" type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} /></Field></Cell>
          </Fields>
          <FieldBox label="Taxable value">{formatMoney(taxable)}</FieldBox>
          <FieldBox label="GST (approx., from the PO rate of tax)">{formatMoney(gst)}</FieldBox>
          <FieldBox label="Bill total (approx.)" style={{ marginBottom: 8 }}><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(taxable + gst)}</span></FieldBox>
          {errors.length > 0 && vendorId && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
          {errors.length === 0 && (willHold ? <div className="note pr" style={{ marginTop: 10 }}>This bill does not match the PO or the accepted quantity. It will be saved on hold and cannot be paid until an approver releases it.</div> : <div className="note pg" style={{ marginTop: 10 }}>PO, GRN and bill agree. The bill will be booked and fall due as per the vendor’s credit terms.</div>)}
          <div className="sub" style={{ marginTop: 8 }}>Due date is worked out from the acceptance date (MSME vendors within the legal limit). TDS is deducted where the vendor has a section.</div>
        </Card>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewBill />
    </Suspense>
  );
}
