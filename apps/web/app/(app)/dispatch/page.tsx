'use client';
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { Button, Card, CardTitle, DarkPanel, AttentionItem, EmptyState, KpiCard, ListItem, Modal, PageHeader, Pill, Row, Stepper, Table, useToast, formatDate, formatDayMonth, formatMoney, formatQty, formatTime, humanize, type Column, type Step } from '@mahisys/ui';
import { ListCard } from '@/components/ListCard';
import { Field } from '@/components/Field';
import { openFile, uploadFile, type Paged } from '@/lib/api';
import { istToday, useAction, useApi, useLookup, usePlantId } from '@/lib/hooks';
import type { DocRow } from '@/lib/types';

interface Ready { so: string; sales_order_id: string; line_id: string; item_id: string; pending: number; available: number; ready: boolean; delivery_date: string }
interface Invoice extends DocRow { customer_id: string; sales_order_id: string | null; total_paise: string; taxable_paise: string; cgst_paise: string; sgst_paise: string; igst_paise: string; einvoice_status: string; due_date: string; transport: { vehicle_no?: string; distance_km?: number; transporter_name?: string; lr_no?: string } | null }
interface InvoiceDetail extends Invoice {
  lines: { id: string; item_id: string; description: string; qty: string; uom: string; lot_id: string | null }[];
  einvoice: { irn: string | null; status: string; ack_dt: string | null; error_message: string | null } | null;
  eway_bills: { ewb_no: string; valid_until: string; distance_km: number; status: string }[];
}

function DispatchModal({ row, onClose }: { row: Ready | null; onClose: () => void }) {
  const [f, setF] = useState({ qty: '', distance_km: '', vehicle_no: '', transporter_name: '', lr_no: '' });
  const go = useAction<void>(() => '/dispatch/invoices', {
    body: () => ({
      sales_order_id: row!.sales_order_id,
      doc_date: istToday(),
      lines: [{ sales_order_line_id: row!.line_id, qty: Number(f.qty || Math.min(row!.pending, row!.available)) }],
      transport: { distance_km: f.distance_km ? Number(f.distance_km) : undefined, vehicle_no: f.vehicle_no || undefined, transporter_name: f.transporter_name || undefined, lr_no: f.lr_no || undefined },
    }),
    invalidate: ['/dispatch', '/sales', '/dashboard', '/accounts', '/finance'],
    success: 'Dispatched: invoice, IRN and e-way bill generated together. The customer is notified.',
  });
  if (!row) return null;
  return (
    <Modal open title={`Dispatch ${row.so}`} onClose={onClose} actions={<Button variant="primary" disabled={go.isPending} onClick={() => go.mutate(undefined, { onSuccess: onClose })}>{go.isPending ? 'Generating…' : 'Dispatch and notify customer'}</Button>}>
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>{`${formatQty(row.pending)} pending · ${formatQty(row.available)} QC-released in stock`}</div>
      <Field label="Quantity" id="d-q"><input id="d-q" className="inp" inputMode="decimal" placeholder={String(Math.min(row.pending, row.available))} value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label="Distance (km)" id="d-k"><input id="d-k" className="inp" inputMode="numeric" value={f.distance_km} onChange={(e) => setF({ ...f, distance_km: e.target.value })} /></Field>
        <Field label="Vehicle no." id="d-v"><input id="d-v" className="inp" value={f.vehicle_no} onChange={(e) => setF({ ...f, vehicle_no: e.target.value.toUpperCase() })} /></Field>
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <Field label="Transporter" id="d-t"><input id="d-t" className="inp" value={f.transporter_name} onChange={(e) => setF({ ...f, transporter_name: e.target.value })} /></Field>
        <Field label="LR no." id="d-l"><input id="d-l" className="inp" value={f.lr_no} onChange={(e) => setF({ ...f, lr_no: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export default function DispatchPage() {
  const plantId = usePlantId();
  const items = useLookup('item');
  const [sel, setSel] = useState<string | null>(null);
  const [disp, setDisp] = useState<Ready | null>(null);
  const ready = useApi<Ready[]>(plantId ? '/dispatch/ready' : null, { plant_id: plantId });
  const invoices = useApi<Paged<Invoice>>('/dispatch/invoices', { pageSize: 500, sort: '-doc_date' });
  const noIrn = useApi<unknown[]>('/dispatch/einvoice/without-irn');
  const detail = useApi<InvoiceDetail>(sel ? `/dispatch/invoices/${sel}` : null);
  const pod = useAction<{ id: string; file_id?: string }>((b) => `/dispatch/invoices/${b.id}/pod`, { body: (b) => ({ file_id: b.file_id }), invalidate: ['/dispatch', '/files'], success: 'Proof of delivery recorded.' });
  const podFiles = useApi<{ id: string; name: string; created_at: string }[]>(sel ? '/files' : null, { entity_type: 'invoice', entity_id: sel });
  const toast = useToast();
  const uploadPod = async (file: File) => {
    if (!sel) return;
    try {
      const f = await uploadFile(file, 'invoice', sel);
      pod.mutate({ id: sel, file_id: f.id });
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };

  const month = istToday().slice(0, 7);
  const k = useMemo(() => {
    const inv = (invoices.data?.data ?? []).filter((i) => i.status !== 'cancelled' && i.doc_date.slice(0, 7) === month);
    const r = ready.data ?? [];
    return { ready: r.filter((x) => x.ready).length, short: r.filter((x) => !x.ready).length, monthValue: inv.reduce((s, i) => s + BigInt(i.total_paise), 0n), monthCount: inv.length };
  }, [invoices.data, ready.data, month]);
  const onLoaded = useCallback((rows: Invoice[]) => setSel((s) => s ?? rows[0]?.id ?? null), []);

  const d = detail.data;
  const steps: Step[] = d
    ? [
        { key: 'inv', title: `Tax invoice ${d.doc_no}`, subtitle: `${formatMoney(d.taxable_paise)} + GST = ${formatMoney(d.total_paise)}`, state: 'ok' },
        { key: 'einv', title: 'E-invoice', subtitle: d.einvoice?.irn ? `IRN generated ${d.einvoice.ack_dt ? formatTime(d.einvoice.ack_dt) : ''} · QR printed on invoice` : d.einvoice?.error_message ?? humanize(d.einvoice_status), state: d.einvoice_status === 'generated' ? 'ok' : d.einvoice_status === 'rejected' ? 'bad' : d.einvoice_status === 'not_applicable' ? 'todo' : 'wait' },
        ...(d.eway_bills.length ? d.eway_bills.map((e) => ({ key: e.ewb_no, title: 'E-way bill', subtitle: `${e.distance_km} km · valid till ${formatDayMonth(e.valid_until)} ${formatTime(e.valid_until)}`, state: 'ok' as const })) : [{ key: 'ewb', title: 'E-way bill', subtitle: 'Not generated (needs distance and vehicle)', state: 'wait' as const }]),
        { key: 'tc', title: 'Test certificate', subtitle: d.lines[0]?.lot_id ? 'From the final inspection readings of the lot' : 'No lot on the invoice line', state: d.lines[0]?.lot_id ? 'ok' : 'wait' },
        { key: 'lr', title: 'Transporter and LR', subtitle: `${d.transport?.transporter_name ?? 'Transporter not set'} · ${d.transport?.lr_no ? `LR ${d.transport.lr_no}` : 'LR number awaited'}`, state: d.transport?.lr_no ? 'ok' : 'wait' },
      ]
    : [];

  const invCols: Column<Invoice>[] = [
    { key: 'n', header: 'Invoice', sort: 'doc_no', render: (r) => <b>{r.doc_no}</b> },
    { key: 'c', header: 'Customer', sort: 'customer_id', render: (r) => r.customer_name ?? '—' },
    { key: 'd', header: 'Date', sort: 'doc_date', render: (r) => formatDate(r.doc_date) },
    { key: 'v', header: 'Value ₹', num: true, sort: 'total_paise', render: (r) => formatMoney(r.total_paise, { plain: true }) },
    { key: 'e', header: 'IRN', sort: 'einvoice_status', render: (r) => <Pill tone={r.einvoice_status === 'generated' ? 'g' : r.einvoice_status === 'rejected' ? 'r' : 'a'}>{humanize(r.einvoice_status)}</Pill> },
  ];

  return (
    <>
      <PageHeader title="Dispatch" sub="One action generates the invoice, IRN, e-way bill and test certificate" />
      <Row>
        <KpiCard label="Ready to dispatch" value={k.ready} tone="g" note="QC-released finished stock" />
        <KpiCard label="Waiting for stock" value={k.short} tone={k.short ? 'a' : 'g'} note="Order lines not yet released" />
        <KpiCard label="Invoiced this month" value={formatMoney(k.monthValue, { compact: true })} tone="b" note={`${k.monthCount} invoices`} />
        <KpiCard label="Invoices without IRN" value={noIrn.data?.length ?? 0} tone={noIrn.data?.length ? 'r' : 'g'} note={noIrn.data?.length ? 'Printing is blocked until IRN' : 'All have an IRN'} />
      </Row>
      <Row style={{ flex: 1 }}>
        <div className="f3" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <Card>
            <CardTitle>Orders ready</CardTitle>
            <Table rowKey={(r) => r.line_id} rows={ready.data ?? []} empty={<EmptyState title={ready.isLoading ? 'Loading…' : 'No order lines pending dispatch'} />} columns={[
              { key: 'so', header: 'Order', render: (r) => <Link href={`/sales/orders/${r.sales_order_id}`}><b>{r.so}</b></Link> },
              { key: 'i', header: 'Item', render: (r) => items.name(r.item_id) },
              { key: 'p', header: 'Pending', num: true, render: (r) => formatQty(r.pending) },
              { key: 'a', header: 'Released stock', num: true, render: (r) => formatQty(r.available) },
              { key: 'd', header: 'Due', render: (r) => formatDayMonth(r.delivery_date) },
              { key: 's', header: 'Status', render: (r) => (r.ready ? <Button small variant="primary" onClick={() => setDisp(r)}>Dispatch</Button> : <Pill tone="a">Waiting for QC stock</Pill>) },
            ]} />
          </Card>
          <ListCard<Invoice> title="Invoices" path="/dispatch/invoices" exportName="invoices" defaultSort="-doc_date" columns={invCols} searchPlaceholder="Search invoice no." onRowClick={(r) => setSel(r.id)} selectedKey={sel} onLoaded={onLoaded} />
        </div>
        <div className="f2" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <Card>
            <CardTitle action={d ? 'Open e-invoice' : undefined} href={d ? `/einvoice/${d.id}` : undefined}>Documents — generated together</CardTitle>
            {d ? <Stepper steps={steps} /> : <EmptyState title={sel ? 'Loading…' : 'Pick an invoice'} />}
            {d && (
              <div style={{ marginTop: 10 }}>
                {(podFiles.data ?? []).map((f) => (
                  <ListItem key={f.id} title={f.name} subtitle={`Proof of delivery · ${formatDate(f.created_at)}`} right={<button className="link" onClick={() => openFile(f.id).catch((e: Error) => toast(e.message, 'bad'))}>Open</button>} />
                ))}
                <label className="btn" style={{ cursor: 'pointer', marginTop: 6 }}>
                  Upload proof of delivery
                  <input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadPod(f); e.target.value = ''; }} />
                </label>
              </div>
            )}
          </Card>
          <DarkPanel tag="AFTER DISPATCH" title="What happens next, by itself">
            <AttentionItem>Customer gets invoice, e-way bill and test certificate on WhatsApp and email.</AttentionItem>
            <AttentionItem>E-way bill expiry is watched while in transit.</AttentionItem>
            <AttentionItem>{d ? `Proof of delivery is asked from the transporter. Payment is due ${formatDate(d.due_date)}; reminders run before and after.` : 'Proof of delivery is asked from the transporter; payment reminders are set.'}</AttentionItem>
          </DarkPanel>
        </div>
      </Row>
      <DispatchModal row={disp} onClose={() => setDisp(null)} />
    </>
  );
}
