'use client';
/**
 * Goods receipt (GRN) against a purchase order: lines come from the PO with the quantity still
 * to come; the storekeeper corrects what actually arrived and notes heat numbers. Items that need
 * inspection go to QC hold.
 */
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, Pill, Row, formatDate, formatQty, unitLabel } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import type { Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { parseQty } from '@/lib/notes';
import { Cell, Fields, RECEIVABLE_PO, n, round4, type GrnDetail, type PoDetail, type PoRow } from '../../../purchase/shared';

interface Gate { id: string; doc_no: string; vehicle_no: string; party_id: string | null; against_id: string | null; party_doc_no: string | null; status: string; direction: string }
interface Draft { qty: string; heat: string; expiry: string }

function NewGrn() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const items = useLookup('item');
  const [poId, setPoId] = useState(params.get('po') ?? '');
  const [gateId, setGateId] = useState('');
  const [challan, setChallan] = useState('');
  const [docDate, setDocDate] = useState(istToday());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const pos = useApi<Paged<PoRow>>('/purchase/orders', { pageSize: 200, sort: '-doc_date', filter: JSON.stringify({ status: RECEIVABLE_PO }) });
  const po = useApi<PoDetail>(poId ? `/purchase/orders/${poId}` : null);
  const gates = useApi<Paged<Gate>>('/stores/gate-entries', { pageSize: 100, sort: '-doc_date', filter: JSON.stringify({ status: ['at_gate'] }) });
  const d = po.data;
  const open = (d?.lines ?? []).filter((l) => n(l.qty) - n(l.received_qty) > 1e-9);
  const vendorGates = (gates.data?.data ?? []).filter((g) => g.direction === 'in' && (!d || !g.party_id || g.party_id === d.vendor_id));

  useEffect(() => {
    if (!d) return;
    setDrafts(Object.fromEntries(open.map((l) => [l.id, { qty: String(round4(n(l.qty) - n(l.received_qty))), heat: '', expiry: '' }])));
    const g = vendorGates.find((x) => x.against_id === d.id) ?? (vendorGates.filter((x) => x.party_id === d.vendor_id).length === 1 ? vendorGates.find((x) => x.party_id === d.vendor_id) : undefined);
    if (g) { setGateId(g.id); setChallan(g.party_doc_no ?? ''); }
  }, [d?.id, gates.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setD = (id: string, p: Partial<Draft>) => setDrafts({ ...drafts, [id]: { ...drafts[id], ...p } });
  const rows = open.map((l) => {
    const dr = drafts[l.id] ?? { qty: '', heat: '', expiry: '' };
    const it = items.map.get(l.item_id);
    const q = parseQty(dr.qty);
    return { l, dr, q, heatNeeded: it?.tracking === 'heat', shelf: !!it?.shelf_life_days, inspect: !!it?.inspection_required, over: q > n(l.qty) - n(l.received_qty) + 1e-9 };
  });
  const used = rows.filter((r) => r.q > 0);
  const errors = [
    !d && 'Choose the purchase order.',
    d && !open.length && 'Everything on this PO has already been received.',
    d && open.length > 0 && !used.length && 'Enter the quantity received on at least one line.',
    used.some((r) => r.heatNeeded && !r.dr.heat.trim()) && 'Enter the heat number from the mill certificate for every heat-tracked item.',
  ].filter(Boolean) as string[];

  const save = useAction<void, GrnDetail>(() => '/stores/grns', {
    body: () => ({
      plant_id: d!.plant_id, vendor_id: d!.vendor_id, doc_date: docDate, gate_entry_id: gateId || undefined, vendor_invoice_no: challan.trim() || undefined,
      lines: used.map((r) => ({ po_line_id: r.l.id, item_id: r.l.item_id, received_qty: r.q, heat_no: r.dr.heat.trim() || undefined, expiry_date: r.dr.expiry || undefined })),
    }),
    invalidate: ['/stores', '/purchase', '/quality'],
    success: (r) => (r.lines.some((l) => l.qc_status === 'hold') ? `GRN ${r.doc_no} saved. Items needing inspection are in QC hold; Quality has been told.` : `GRN ${r.doc_no} saved. Stock is in the main stores.`),
  });

  if (me.data && !can(me.data, 'grn', 'create')) return <EmptyState title="You cannot receive goods">Ask the storekeeper or stores head.</EmptyState>;

  return (
    <>
      <DocHeader
        icon="GRN"
        title={d ? `Receive goods · ${d.doc_no}` : 'Receive goods (GRN)'}
        sub={d ? `${d.vendor_name ?? ''} · PO dated ${formatDate(d.doc_date)}` : 'Choose the purchase order the goods came against'}
        actions={
          <>
            <Button onClick={() => router.back()}>Cancel</Button>
            <Button variant="primary" disabled={errors.length > 0 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: (r) => router.push(`/stores/grns/${r.id}`) })}>
              {save.isPending ? 'Saving…' : 'Save GRN'}
            </Button>
          </>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <Field label="Purchase order" id="grn-po">
            <Select id="grn-po" value={poId} onChange={(v) => { setPoId(v); setGateId(''); setChallan(''); }} placeholder="Choose a PO…" options={(pos.data?.data ?? []).map((p) => ({ value: p.id, label: `${p.doc_no} · ${p.vendor_name ?? ''}` }))} />
          </Field>
          {!poId ? (
            <EmptyState title="No PO chosen">Only approved or sent POs with quantity still to come are listed.</EmptyState>
          ) : !d ? (
            <EmptyState title={po.error ? 'Could not load the PO' : 'Loading…'}>{po.error ? (po.error as Error).message : undefined}</EmptyState>
          ) : (
            <>
              <CardTitle>What arrived</CardTitle>
              {rows.length === 0 && <EmptyState title="Fully received" />}
              {rows.map((r) => (
                <div key={r.l.id} style={{ borderBottom: '1px solid #EEF1F8', paddingBottom: 6, marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                    <span><b>{r.l.item_code}</b> <small style={{ color: '#6B7499' }}>{r.l.item_name}</small></span>
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <Pill tone="n">{`Still to come ${formatQty(round4(n(r.l.qty) - n(r.l.received_qty)), r.l.uom)}`}</Pill>
                      {r.inspect && <Pill tone="a">Goes to QC hold</Pill>}
                    </span>
                  </div>
                  <Fields>
                    <Cell w={110}><Field label={`Received (${unitLabel(r.l.uom)})`} id={`gq-${r.l.id}`}><input id={`gq-${r.l.id}`} className="inp" inputMode="decimal" value={r.dr.qty} onChange={(e) => setD(r.l.id, { qty: e.target.value })} style={r.over ? { borderColor: '#C77700' } : undefined} /></Field></Cell>
                    <Cell w={140}><Field label={r.heatNeeded ? 'Heat no. (required)' : 'Heat / batch no. (optional)'} id={`gh-${r.l.id}`}><input id={`gh-${r.l.id}`} className="inp" value={r.dr.heat} onChange={(e) => setD(r.l.id, { heat: e.target.value })} placeholder="H-24-7781" /></Field></Cell>
                    {r.shelf && <Cell w={140}><Field label="Expiry date" id={`ge-${r.l.id}`}><input id={`ge-${r.l.id}`} className="inp" type="date" value={r.dr.expiry} onChange={(e) => setD(r.l.id, { expiry: e.target.value })} /></Field></Cell>}
                  </Fields>
                  {r.over && <div className="note pa" style={{ marginTop: -4 }}>More than ordered. It is accepted only within the excess tolerance set for stores.</div>}
                </div>
              ))}
              <div className="sub">Clear the quantity of a line that did not come. Each line gets its own lot number for traceability.</div>
            </>
          )}
        </Card>
        <Card flex={2}>
          <CardTitle>Vehicle and documents</CardTitle>
          <Field label="Gate entry (vehicle at the gate)" id="grn-g">
            <Select id="grn-g" value={gateId} onChange={(v) => { setGateId(v); const g = vendorGates.find((x) => x.id === v); if (g?.party_doc_no && !challan) setChallan(g.party_doc_no); }} placeholder="None" options={vendorGates.map((g) => ({ value: g.id, label: `${g.doc_no} · ${g.vehicle_no}${g.party_doc_no ? ` · ${g.party_doc_no}` : ''}` }))} />
          </Field>
          <Field label="Vendor invoice / challan no." id="grn-c"><input id="grn-c" className="inp" value={challan} onChange={(e) => setChallan(e.target.value)} placeholder="HS/1182" /></Field>
          <Field label="GRN date" id="grn-d"><input id="grn-d" className="inp" type="date" value={docDate} max={istToday()} onChange={(e) => setDocDate(e.target.value)} /></Field>
          {errors.length > 0 && poId && <div className="note pa" style={{ marginTop: 10 }}>{errors[0]}</div>}
          <div className="note pc" style={{ marginTop: 10 }}>Saving adds the stock lot by lot, marks the vehicle unloaded and tells Quality about items to inspect.</div>
        </Card>
      </Row>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <NewGrn />
    </Suspense>
  );
}
