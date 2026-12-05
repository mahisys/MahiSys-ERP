'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, KpiCard, Modal, Pill, Row, Stepper, Table, formatDate, formatDayMonth, formatMoney, formatQty, formatTime, humanize, useToast, type Step, type Tone } from '@mahisys/ui';
import { apiBlob, type Paged } from '@/lib/api';
import { can, istToday, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { Field, Select } from './Field';
import { QrCode } from './QrCode';

interface Line { id: string; item_id: string; description: string; hsn: string; qty: string; uom: string; rate_paise: string; taxable_paise: string; gst_percent: string; cgst_paise: string; sgst_paise: string; igst_paise: string }
interface EStep { at: string; ok: boolean; step: string; note?: string }
interface Invoice {
  id: string;
  doc_no: string;
  doc_date: string;
  doc_type: string;
  customer_id: string;
  sales_order_id: string | null;
  taxable_paise: string;
  cgst_paise: string;
  sgst_paise: string;
  igst_paise: string;
  round_off_paise: string;
  total_paise: string;
  status: string;
  einvoice_status: string;
  created_at: string;
  lines: Line[];
  einvoice: { irn: string | null; ack_no: string | null; ack_dt: string | null; signed_qr: string | null; status: string; error_code: string | null; error_message: string | null; steps: EStep[] | null; payload: unknown; cancelled_at: string | null; cancel_reason: string | null } | null;
  eway_bills: { ewb_no: string; valid_until: string; distance_km: number; vehicle_no: string | null; status: string }[];
}
interface ListInv { id: string; doc_no: string; doc_date: string; doc_type: string; customer_id: string; customer_name?: string | null; total_paise: string; taxable_paise: string; einvoice_status: string; status: string; created_at: string }

const STEP: Record<string, { title: string; sub: string }> = {
  prevalidate: { title: 'Validated', sub: 'GSTIN, HSN, tax and totals' },
  payload_built: { title: 'Sent to the invoice portal', sub: 'Through the GST Suvidha Provider' },
  irn_generated: { title: 'IRN and signed QR received', sub: 'Printed on the invoice' },
  eway_bill_generated: { title: 'E-way bill generated', sub: 'Vehicle details added' },
  rejected: { title: 'Rejected by the portal', sub: '' },
  cancelled: { title: 'IRN cancelled', sub: '' },
};

const mask = (s: string | null | undefined, head = 8, tail = 8) => (!s ? '—' : s.length <= head + tail ? s : `${s.slice(0, head)}…${s.slice(-tail)}`);

function irnPill(s: string, at?: string | null): { label: string; tone: Tone } {
  if (s === 'generated') return { label: `Generated${at ? ` ${formatTime(at)}` : ''}`, tone: 'g' };
  if (s === 'rejected') return { label: 'Rejected', tone: 'r' };
  if (s === 'cancelled') return { label: 'Cancelled', tone: 'n' };
  if (s === 'not_applicable') return { label: 'Not applicable', tone: 'n' };
  return { label: humanize(s), tone: 'a' };
}

export function EinvoiceView({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const customers = useLookup('customer');
  const me = useMe();
  const inv = useApi<Invoice>(`/dispatch/invoices/${id}`);
  const recent = useApi<Paged<ListInv>>('/dispatch/invoices', { pageSize: 200, sort: '-doc_date' });
  const monthStart = `${istToday().slice(0, 8)}01`;
  const gstr1 = useApi<{ b2b: { val_paise: string }[]; needs_verification?: boolean }>('/gst/gstr1', { from: monthStart, to: istToday() });
  const noIrn = useApi<{ doc_no?: string; age_days?: number }[]>('/dispatch/einvoice/without-irn');
  const mode = useApi<{ adapter: string; live: boolean }>('/dispatch/einvoice/mode');
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState({ code: '', remark: '' });
  const retry = useAction<void>(() => `/dispatch/invoices/${id}/retry-irn`, { body: () => ({}), invalidate: ['/dispatch'], success: 'IRN request sent again.' });
  const doCancel = useAction<void>(() => `/dispatch/invoices/${id}/cancel`, { body: () => ({ reason_code: reason.code, remark: reason.remark }), invalidate: ['/dispatch', '/accounts'], success: 'Invoice cancelled: IRN (if any) cancelled, voucher reversed and stock put back.' });

  const k = useMemo(() => {
    const all = recent.data?.data ?? [];
    const today = istToday();
    const todays = all.filter((i) => i.doc_date.slice(0, 10) === today || i.created_at.slice(0, 10) === today);
    const month = all.filter((i) => i.doc_date.slice(0, 7) === today.slice(0, 7) && i.einvoice_status === 'generated');
    const rejected = all.filter((i) => i.einvoice_status === 'rejected');
    return { todays, todaysIrn: todays.filter((i) => i.einvoice_status === 'generated').length, month: month.reduce((s, i) => s + BigInt(i.total_paise), 0n), rejected };
  }, [recent.data]);

  if (inv.error) return <EmptyState title="Could not open this invoice">{(inv.error as Error).message}</EmptyState>;
  if (!inv.data) return <EmptyState title="Loading…" />;
  const d = inv.data;
  const e = d.einvoice;
  const ewb = d.eway_bills[0];
  const intra = BigInt(d.igst_paise) === 0n;
  const gst = d.lines[0] ? Number(d.lines[0].gst_percent) : 0;
  const steps: Step[] = [
    { key: 'saved', title: 'Invoice saved', subtitle: d.sales_order_id ? 'From dispatch' : 'Manual invoice', state: 'ok', at: formatTime(d.created_at, true) },
    ...(e?.steps ?? []).map((s, i) => ({ key: `${s.step}-${i}`, title: STEP[s.step]?.title ?? humanize(s.step), subtitle: s.ok ? (s.step === 'eway_bill_generated' && ewb ? `${ewb.distance_km} km · ${ewb.vehicle_no ?? 'vehicle'} ` : STEP[s.step]?.sub) : s.note ?? e?.error_message ?? 'Failed', state: (s.ok ? 'ok' : 'bad') as Step['state'], at: formatTime(s.at, true) })),
    ...(d.status === 'saved' && e?.status === 'generated' ? [{ key: 'posted', title: 'Posted to ledger and GSTR-1', subtitle: `Sales, ${intra ? 'CGST, SGST' : 'IGST'}, receivable`, state: 'ok' as const }] : []),
    ...(e && e.status !== 'generated' && e.status !== 'cancelled' && e.status !== 'rejected' ? [{ key: 'pending', title: 'Waiting for IRN', subtitle: 'Retrying with backoff; a task is raised for the accountant', state: 'wait' as const }] : []),
  ];
  const ip = irnPill(d.einvoice_status, e?.ack_dt);

  return (
    <>
      <DocHeader
        icon="IRN"
        title={`${d.doc_type === 'CRN' ? 'Credit note' : d.doc_type === 'DBN' ? 'Debit note' : 'GST e-Invoice'} · ${d.doc_no}`}
        sub={[customers.name(d.customer_id), `${d.doc_type === 'INV' ? 'Tax invoice' : d.doc_type === 'CRN' ? 'Credit note' : humanize(d.doc_type)} dated ${formatDate(d.doc_date)}`].join(' · ')}
        pills={
          <>
            <Pill tone={ip.tone}>{d.einvoice_status === 'generated' ? (mode.data?.live ? 'IRN generated · live' : 'TEST IRN · not on GST portal') : ip.label}</Pill>
            {e?.signed_qr && <Pill tone="c">Signed QR on invoice</Pill>}
            {ewb ? <Pill tone="b">E-way bill linked</Pill> : <Pill tone="n">No e-way bill</Pill>}
          </>
        }
        actions={
          <>
            {d.einvoice_status === 'generated' ? (
              <Button onClick={() => setCancel(true)}>Cancel IRN</Button>
            ) : (
              d.einvoice_status !== 'cancelled' && <Button disabled={retry.isPending} onClick={() => retry.mutate()}>Retry IRN</Button>
            )}
            {d.einvoice_status !== 'generated' && d.doc_type === 'INV' && d.status === 'saved' && <Button onClick={() => setCancel(true)}>Cancel invoice</Button>}
            {d.doc_type === 'INV' && d.status === 'saved' && can(me.data, 'credit_note', 'create') && (
              <Button onClick={() => router.push(`/notes/credit/new?invoice=${id}`)}>Raise credit note</Button>
            )}
            <Button
              disabled={!e?.payload}
              onClick={() => {
                const url = URL.createObjectURL(new Blob([JSON.stringify(e?.payload, null, 2)], { type: 'application/json' }));
                const a = document.createElement('a');
                a.href = url;
                a.download = `${d.doc_no.replace(/\//g, '-')}-einvoice.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download JSON
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                // Open the server-rendered PDF (GST print with IRN and QR) in a new tab.
                const tab = window.open('', '_blank');
                try {
                  const blob = await apiBlob(`/dispatch/invoices/${id}/pdf`);
                  const url = URL.createObjectURL(blob);
                  if (tab) tab.location.href = url;
                  else window.location.href = url;
                  setTimeout(() => URL.revokeObjectURL(url), 60_000);
                } catch (ex) {
                  tab?.close();
                  toast((ex as Error).message, 'bad');
                }
              }}
            >
              {d.doc_type === 'CRN' ? 'Print credit note' : 'Print invoice'}
            </Button>
          </>
        }
      />
      <Row>
        <KpiCard label="E-invoices today" value={k.todays.length} tone="g" note={k.todays.length ? `${k.todaysIrn} of ${k.todays.length} have an IRN` : 'None yet today'} />
        <KpiCard label="Pending IRN" value={noIrn.data?.length ?? 0} tone={noIrn.data?.length ? 'r' : 'g'} note={noIrn.data?.length ? 'Escalates before the reporting window closes' : 'Oldest unreported: none'} />
        <KpiCard label="Needs a fix" value={k.rejected.length} tone={k.rejected.length ? 'r' : 'g'} note={k.rejected[0] ? `${k.rejected[0].doc_no} · rejected` : 'No rejections'} />
        <KpiCard label="GSTR-1 this month" value={formatMoney((gstr1.data?.b2b ?? []).reduce((s, r) => s + BigInt(r.val_paise), 0n), { compact: true })} tone="b" note={`${gstr1.data?.b2b.length ?? 0} B2B invoices · auto-filled from IRNs`} />
      </Row>
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>Invoice lines</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={d.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <b>{l.description}</b> },
              { key: 'h', header: 'HSN', render: (l) => l.hsn },
              { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty, l.uom) },
              { key: 'r', header: 'Rate ₹', num: true, render: (l) => formatMoney(l.rate_paise, { plain: true }) },
              { key: 't', header: 'Taxable ₹', num: true, render: (l) => formatMoney(l.taxable_paise, { plain: true }) },
            ]}
            footer={
              <>
                {(intra
                  ? [
                      { k: 'c', l: `CGST ${gst / 2}%`, v: d.cgst_paise },
                      { k: 's', l: `SGST ${gst / 2}%`, v: d.sgst_paise },
                    ]
                  : [{ k: 'i', l: `IGST ${gst}%`, v: d.igst_paise }]
                ).map((x) => (
                  <tr key={x.k}>
                    <td>{x.l}</td>
                    <td colSpan={3} />
                    <td className="n">{formatMoney(x.v, { plain: true })}</td>
                  </tr>
                ))}
                {BigInt(d.round_off_paise) !== 0n && (
                  <tr>
                    <td>Round off</td>
                    <td colSpan={3} />
                    <td className="n">{formatMoney(d.round_off_paise, { plain: true, decimals: 2 })}</td>
                  </tr>
                )}
                <tr>
                  <td><b style={{ fontSize: 15 }}>Invoice total</b></td>
                  <td colSpan={3} />
                  <td className="n"><b style={{ fontSize: 15 }}>{formatMoney(d.total_paise)}</b></td>
                </tr>
              </>
            }
          />
          <div className="ct" style={{ marginTop: 16 }}>Recent documents</div>
          <Table
            rowKey={(r) => r.id}
            rows={(recent.data?.data ?? []).slice(0, 6)}
            onRowClick={(r) => router.push(`/einvoice/${r.id}`)}
            selectedKey={id}
            columns={[
              { key: 'n', header: 'Document', render: (r) => <><b>{r.doc_no}</b>{r.doc_type === 'CRN' ? ' credit note' : r.doc_type === 'DBN' ? ' debit note' : ''}</> },
              { key: 'p', header: 'Party', render: (r) => r.customer_name ?? customers.name(r.customer_id) },
              { key: 'v', header: 'Value ₹', num: true, render: (r) => formatMoney(r.total_paise, { plain: true }) },
              { key: 's', header: 'IRN status', render: (r) => { const p = irnPill(r.einvoice_status); return <Pill tone={p.tone}>{p.label}</Pill>; } },
            ]}
          />
        </Card>
        <div className="f2" style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <Card style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
            {e?.signed_qr ? <QrCode value={e.signed_qr} /> : <EmptyState title="No signed QR yet" />}
            <div style={{ flex: 1, minWidth: 220 }}>
              <FieldBox label="IRN">{e?.irn ? `${mask(e.irn)} · ${e.irn.length} characters` : '—'}</FieldBox>
              <FieldBox label="Acknowledgement">{e?.ack_no ? `No. ${mask(e.ack_no, 4, 3)} · ${formatDayMonth(e.ack_dt)} ${formatTime(e.ack_dt, true)}` : '—'}</FieldBox>
              <FieldBox label="E-way bill" style={{ marginBottom: 0 }}>{ewb ? `${mask(ewb.ewb_no, 4, 4)} · valid till ${formatDayMonth(ewb.valid_until)}` : '—'}</FieldBox>
            </div>
          </Card>
          <Card>
            <CardTitle>Live status</CardTitle>
            <Stepper steps={steps} />
            {e?.error_message && <div className="note pr" style={{ marginTop: 8 }}>{e.error_message}</div>}
          </Card>
        </div>
      </Row>
      <Modal open={cancel} title={d.einvoice_status === 'generated' ? 'Cancel IRN' : 'Cancel invoice'} onClose={() => setCancel(false)} actions={<Button variant="primary" disabled={!reason.code || reason.remark.length < 3 || doCancel.isPending} onClick={() => doCancel.mutate(undefined, { onSuccess: () => setCancel(false) })}>{d.einvoice_status === 'generated' ? 'Cancel IRN' : 'Cancel invoice'}</Button>}>
        <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>Allowed only within the cancellation window. After that, raise a credit note.</div>
        <Field label="Reason" id="c-r"><Select id="c-r" value={reason.code} onChange={(v) => setReason({ ...reason, code: v })} options={[{ value: '1', label: 'Duplicate' }, { value: '2', label: 'Data entry mistake' }, { value: '3', label: 'Order cancelled' }, { value: '4', label: 'Other' }]} /></Field>
        <Field label="Remark" id="c-m"><input id="c-m" className="inp" value={reason.remark} onChange={(ev) => setReason({ ...reason, remark: ev.target.value })} /></Field>
      </Modal>
    </>
  );
}
