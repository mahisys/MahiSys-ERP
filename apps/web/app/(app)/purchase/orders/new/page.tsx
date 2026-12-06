'use client';
/**
 * New purchase order: vendor and lines typed in, or filled from an approved indent (open
 * quantities, estimated rates and the needed-by date). Saving sends it through the approval matrix.
 */
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { mulQtyRate } from '@mahisys/domain';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Row, formatMoney, unitLabel } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { addDaysStr, can, istToday, useAction, useApi, useLookup, useMe, usePlantId } from '@/lib/hooks';
import { parseQty, parseRate } from '@/lib/notes';
import { Cell, Fields, n, paiseToRupees, round4, type IndentDetail, type PoDetail } from '../../shared';
import type { DocRow } from '@/lib/types';

interface Line { item_id: string; qty: string; rate: string; gst: string; due: string; indent_line_id?: string }

function NewPo() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const plantId = usePlantId();
  const items = useLookup('item');
  const vendors = useLookup('vendor');
  const [indentId, setIndentId] = useState(params.get('indent') ?? '');
  const [vendorId, setVendorId] = useState(params.get('vendor') ?? '');
  const [docDate, setDocDate] = useState(istToday());
  const [terms, setTerms] = useState('');
  const [lines, setLines] = useState<Line[]>([{ item_id: '', qty: '', rate: '', gst: '', due: addDaysStr(istToday(), 7) }]);
  const indents = useApi<Paged<DocRow>>('/purchase/indents', { pageSize: 100, sort: '-doc_date', filter: JSON.stringify({ status: ['approved'] }) });
  const indent = useApi<IndentDetail>(indentId ? `/purchase/indents/${indentId}` : null);

  // Filling from an indent: open quantity of each line at the estimated rate.
  useEffect(() => {
    const d = indent.data;
    if (!d || items.loading) return;
    const due = d.required_by ? d.required_by.slice(0, 10) : addDaysStr(istToday(), 7);
    const open = d.lines.filter((l) => n(l.qty) - n(l.ordered_qty) > 1e-9);
    if (open.length) setLines(open.map((l) => ({ item_id: l.item_id, qty: String(round4(n(l.qty) - n(l.ordered_qty))), rate: paiseToRupees(l.est_rate_paise), gst: String(n(items.map.get(l.item_id)?.gst_percent as string)), due, indent_line_id: l.id })));
  }, [indent.data, items.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = vendors.map.get(vendorId);
    if (v && !terms) setTerms(`${Number(v.agreed_credit_days ?? 30)} days`);
  }, [vendorId, vendors.map]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (i: number, p: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const pickItem = (i: number, itemId: string) => {
    const it = items.map.get(itemId);
    set(i, { item_id: itemId, rate: it?.last_purchase_rate_paise ? paiseToRupees(it.last_purchase_rate_paise as string) : '', gst: it ? String(Number(it.gst_percent ?? 18)) : '', due: addDaysStr(docDate, Number(it?.lead_time_days ?? 7)) });
  };
  const parsed = lines.map((l) => ({ l, q: parseQty(l.qty), r: parseRate(l.rate), g: l.gst.trim() === '' ? undefined : Number(l.gst) }));
  const used = parsed.filter((x) => x.l.item_id);
  const total = used.reduce((s, x) => s + (x.q && x.r ? mulQtyRate(x.q, x.r) : 0n), 0n);
  const errors = [
    !vendorId && 'Choose the vendor.',
    !used.length && 'Add at least one item.',
    used.some((x) => !x.q) && 'Every item needs a quantity.',
    used.some((x) => !x.r) && 'Every item needs a rate.',
    used.some((x) => x.g !== undefined && !(x.g >= 0 && x.g <= 28)) && 'GST % must be between 0 and 28.',
    used.some((x) => !x.l.due) && 'Every item needs a due date.',
  ].filter(Boolean) as string[];

  const save = useAction<void, PoDetail>(() => '/purchase/orders', {
    body: () => ({ plant_id: plantId, vendor_id: vendorId, doc_date: docDate, payment_terms: terms.trim() || undefined, lines: used.map((x) => ({ item_id: x.l.item_id, qty: x.q, rate_paise: x.r!.toString(), due_date: x.l.due, gst_percent: x.g, indent_line_id: x.l.indent_line_id })) }),
    invalidate: ['/purchase'],
    success: (r) => (r.status === 'pending_approval' ? `PO ${r.doc_no} created. It is waiting for approval; it goes to the vendor once approved.` : `PO ${r.doc_no} created and approved.`),
  });

  if (me.data && !can(me.data, 'purchase_order', 'create')) return <EmptyState title="You cannot raise purchase orders">Ask the purchase team.</EmptyState>;
  const buyable = items.rows.filter((i) => i.make_or_buy !== 'make').map((i) => ({ value: i.id, label: `${i.code} · ${i.name}` }));

  return (
    <>
      <DocHeader
        icon="PO"
        title={indent.data ? `New purchase order · from indent ${indent.data.doc_no}` : 'New purchase order'}
        sub="Choose the vendor and the items. The PO follows the approval matrix and goes to the vendor once approved."
        actions={
          <>
            <Button onClick={() => router.back()}>Cancel</Button>
            <Button variant="primary" disabled={errors.length > 0 || !plantId || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => router.push(`/purchase/orders/${r.id}`) })}>
              {save.isPending ? 'Saving…' : 'Save PO'}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Fields>
            <Cell w={200}><Field label="Vendor" id="po-v"><Select id="po-v" value={vendorId} onChange={setVendorId} options={vendors.rows.map((v) => ({ value: v.id, label: `${v.name}${v.msme_category ? ' · MSME' : ''}` }))} /></Field></Cell>
            <Cell w={200}><Field label="Fill from approved indent (optional)" id="po-in"><Select id="po-in" value={indentId} onChange={setIndentId} placeholder="None — type the items" options={(indents.data?.data ?? []).map((i) => ({ value: i.id, label: `${i.doc_no} · ${i.doc_date.slice(0, 10)}` }))} /></Field></Cell>
          </Fields>
          <CardTitle>Items</CardTitle>
          {lines.map((l, i) => (
            <div key={i} style={{ borderBottom: '1px solid #EEF1F8', paddingBottom: 6, marginBottom: 10 }}>
              <Fields>
                <Cell w={220}><Field label={`Item ${i + 1}`} id={`pl-i-${i}`}><Select id={`pl-i-${i}`} value={l.item_id} onChange={(v) => pickItem(i, v)} options={buyable} /></Field></Cell>
                <Cell w={90}><Field label={`Qty${l.item_id ? ` (${unitLabel(String(items.map.get(l.item_id)?.uom ?? ''))})` : ''}`} id={`pl-q-${i}`}><input id={`pl-q-${i}`} className="inp" inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></Field></Cell>
                <Cell w={100}><Field label="Rate ₹" id={`pl-r-${i}`}><input id={`pl-r-${i}`} className="inp" inputMode="decimal" value={l.rate} onChange={(e) => set(i, { rate: e.target.value })} /></Field></Cell>
                <Cell w={70}><Field label="GST %" id={`pl-g-${i}`}><input id={`pl-g-${i}`} className="inp" inputMode="decimal" value={l.gst} onChange={(e) => set(i, { gst: e.target.value })} /></Field></Cell>
                <Cell w={140}><Field label="Due on" id={`pl-d-${i}`}><input id={`pl-d-${i}`} className="inp" type="date" value={l.due} onChange={(e) => set(i, { due: e.target.value })} /></Field></Cell>
              </Fields>
              {l.indent_line_id && <div className="sub" style={{ fontSize: 12.5, marginTop: -4 }}>From indent {indent.data?.doc_no}</div>}
            </div>
          ))}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button small onClick={() => setLines([...lines, { item_id: '', qty: '', rate: '', gst: '', due: addDaysStr(docDate, 7) }])}>Add another item</Button>
            {lines.length > 1 && <Button small onClick={() => setLines(lines.slice(0, -1))}>Remove last</Button>}
          </div>
        </Card>
        <Card flex={2}>
          <CardTitle>Terms</CardTitle>
          <Field label="PO date" id="po-d"><input id="po-d" className="inp" type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
          <Field label="Payment terms" id="po-t"><input id="po-t" className="inp" value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="30 days" /></Field>
          <FieldBox label="Order value before GST"><span style={{ fontFamily: 'Space Grotesk', fontSize: 20 }}>{formatMoney(total)}</span></FieldBox>
          {errors.length > 0 && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
        </Card>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewPo />
    </Suspense>
  );
}
