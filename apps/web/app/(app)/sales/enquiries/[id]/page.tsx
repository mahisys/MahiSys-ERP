'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Modal, Pill, Row, StatusPill, Table, formatDate, formatMoney, formatQty, useToast } from '@mahisys/ui';
import { rupeesToPaise } from '@mahisys/domain';
import { Field } from '@/components/Field';
import { post } from '@/lib/api';
import { istToday, useApi, useLookup, usePlantId } from '@/lib/hooks';
import type { CostSheet, Quotation } from '@/lib/types';

interface EnquiryLine { id: string; item_id: string | null; description: string; qty: string; uom: string; needs_feasibility: boolean }

/** Opens the new-item form in Engineering, filled in from the enquiry line. */
const newItemHref = (l: EnquiryLine) => `/engineering?new=1&name=${encodeURIComponent(l.description)}&uom=${encodeURIComponent(l.uom)}`;
interface EnquiryDetail {
  id: string;
  plant_id: string;
  doc_no: string;
  doc_date: string;
  customer_id: string;
  channel: string;
  status: string;
  required_by: string | null;
  lines: EnquiryLine[];
  quotations: Quotation[];
}

interface Draft {
  line: EnquiryLine;
  delivery: string;
  rate: string;
  sheet?: CostSheet & { unit_price_paise?: string; margin_below_floor?: boolean };
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const paiseToRupees = (p?: string | null) => (p ? (Number(BigInt(p)) / 100).toFixed(2) : '');

/** Enquiry → cost sheet per line → quotation. Rate defaults to the cost sheet's price and can be changed. */
function MakeQuotation({ e, open, onClose }: { e: EnquiryDetail; open: boolean; onClose: () => void }) {
  const items = useLookup('item');
  const router = useRouter();
  const toast = useToast();
  const qc = useQueryClient();
  const plantId = usePlantId();
  const quotable = e.lines.filter((l) => l.item_id);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [terms, setTerms] = useState('30 days');
  const [validDays, setValidDays] = useState('30');
  const [busy, setBusy] = useState<'cost' | 'save' | null>(null);

  useEffect(() => {
    if (!open) return;
    const fallback = e.required_by ? e.required_by.slice(0, 10) : addDays(istToday(), 21);
    setDrafts(quotable.map((line) => ({ line, delivery: fallback, rate: '' })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, e.id]);

  async function workOutPrice() {
    setBusy('cost');
    try {
      const next: Draft[] = [];
      for (const d of drafts) {
        const sheet = await post<Draft['sheet']>('/sales/cost-sheets', { item_id: d.line.item_id, enquiry_line_id: d.line.id, customer_id: e.customer_id, quantity: Number(d.line.qty) });
        next.push({ ...d, sheet, rate: d.rate || paiseToRupees(sheet?.unit_price_paise) });
      }
      setDrafts(next);
    } catch (err) {
      toast((err as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  }

  let ratesOk = true;
  const rates = drafts.map((d) => {
    if (!d.rate) return null;
    try {
      const p = rupeesToPaise(d.rate.replace(/,/g, '').trim());
      if (p <= 0n) ratesOk = false;
      return p;
    } catch {
      ratesOk = false;
      return null;
    }
  });
  const missingRate = drafts.some((d, i) => !rates[i] && !(d.sheet && d.sheet.unit_price_paise && BigInt(d.sheet.unit_price_paise) > 0n));

  async function save() {
    setBusy('save');
    try {
      const q = await post<{ id: string; status: string; doc_no: string }>('/sales/quotations', {
        plant_id: e.plant_id ?? plantId,
        customer_id: e.customer_id,
        enquiry_id: e.id,
        doc_date: istToday(),
        valid_days: Number(validDays) || 30,
        payment_terms: terms || undefined,
        lines: drafts.map((d, i) => ({ item_id: d.line.item_id, qty: Number(d.line.qty), delivery_date: d.delivery, cost_sheet_id: d.sheet?.id, rate_paise: rates[i] ? rates[i]!.toString() : undefined })),
      });
      qc.invalidateQueries({ predicate: (x) => typeof x.queryKey[0] === 'string' && (x.queryKey[0] as string).startsWith('/sales') });
      toast(q.status === 'held' ? `Quotation ${q.doc_no} made. Margin is below the floor, so it waits for the owner's approval.` : `Quotation ${q.doc_no} made. Check it and send it to the customer.`, q.status === 'held' ? 'info' : 'ok');
      onClose();
      router.push(`/sales/quotations/${q.id}`);
    } catch (err) {
      toast((err as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  }

  const priced = drafts.some((d) => d.sheet);
  return (
    <Modal
      open={open}
      title={`Make quotation · ${e.doc_no}`}
      onClose={onClose}
      actions={
        <>
          <Button disabled={!drafts.length || busy !== null} onClick={workOutPrice}>{busy === 'cost' ? 'Working out…' : priced ? 'Work out price again' : 'Work out price'}</Button>
          <Button variant="primary" disabled={!drafts.length || !ratesOk || missingRate || drafts.some((d) => !d.delivery) || busy !== null} onClick={save}>{busy === 'save' ? 'Saving…' : 'Create quotation'}</Button>
        </>
      }
    >
      {e.lines.length > quotable.length && (
        <div className="note pa" style={{ marginBottom: 10 }}>
          {e.lines.length - quotable.length} line(s) are for items not in the item master yet. Add the item (with its BOM and routing) in Engineering, then log it again to quote it:{' '}
          {e.lines.filter((l) => !l.item_id).map((l, i) => (
            <span key={l.id}>
              {i > 0 && ', '}
              <Link href={newItemHref(l)}>add “{l.description}” as a new item</Link>
            </span>
          ))}
        </div>
      )}
      {!drafts.length ? (
        <EmptyState title="Nothing to quote">None of the lines is linked to an item.</EmptyState>
      ) : (
        <>
          <div className="note" style={{ marginBottom: 10 }}>
            <b>Work out price</b> makes a cost sheet from the item&apos;s BOM, routing and last purchase rates and fills in the suggested rate. You can change any rate.
          </div>
          {drafts.map((d, i) => {
            const it = items.map.get(d.line.item_id!);
            const r = d.sheet?.result as Record<string, unknown> | undefined;
            return (
              <div key={d.line.id} style={{ borderTop: i ? '1px solid var(--line, #e5e7eb)' : undefined, paddingTop: i ? 10 : 0, marginTop: i ? 10 : 0 }}>
                <b>{it ? `${it.code} · ${it.name}` : d.line.description}</b> <small>· {formatQty(d.line.qty, d.line.uom)}</small>
                {r && (
                  <div style={{ display: 'flex', gap: 8, margin: '6px 0', flexWrap: 'wrap' }}>
                    <Pill tone="c">{`Cost ${formatMoney(r.unitCostPaise as string)}/pc`}</Pill>
                    <Pill tone="b">{`Suggested ${formatMoney(r.unitPricePaise as string)}/pc`}</Pill>
                    {BigInt((r.unitCostPaise as string) ?? '0') === 0n && <Pill tone="a">No BOM/routing cost found — enter the rate</Pill>}
                    {d.sheet?.margin_below_floor && <Pill tone="r">Below margin floor</Pill>}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 10 }}>
                  <Field label="Rate ₹ per piece" id={`qr-${i}`}>
                    <input id={`qr-${i}`} className="inp" inputMode="decimal" value={d.rate} placeholder={d.sheet ? '' : 'Work out price or type'} onChange={(ev) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, rate: ev.target.value } : x)))} />
                  </Field>
                  <Field label="Delivery date" id={`qd-${i}`}>
                    <input id={`qd-${i}`} className="inp" type="date" value={d.delivery} onChange={(ev) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, delivery: ev.target.value } : x)))} />
                  </Field>
                </div>
              </div>
            );
          })}
          <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
            <Field label="Payment terms" id="q-terms">
              <input id="q-terms" className="inp" value={terms} onChange={(ev) => setTerms(ev.target.value)} />
            </Field>
            <Field label="Valid for (days)" id="q-valid">
              <input id="q-valid" className="inp" inputMode="numeric" value={validDays} onChange={(ev) => setValidDays(ev.target.value)} />
            </Field>
          </div>
        </>
      )}
    </Modal>
  );
}

export default function EnquiryPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [make, setMake] = useState(false);
  const e = useApi<EnquiryDetail>(`/sales/enquiries/${id}`);
  const customers = useLookup('customer');
  const items = useLookup('item');
  if (e.error) return <EmptyState title="Could not open this enquiry">{(e.error as Error).message}</EmptyState>;
  if (!e.data) return <EmptyState title="Loading…" />;
  const d = e.data;
  const quotable = d.lines.some((l) => l.item_id);

  return (
    <>
      <DocHeader
        icon="EQ"
        title={`Enquiry ${d.doc_no}`}
        sub={[customers.name(d.customer_id), `received ${formatDate(d.doc_date)}`, `via ${d.channel}`].join(' · ')}
        pills={
          <>
            <StatusPill status={d.status} />
            {d.lines.some((l) => l.needs_feasibility) && <Pill tone="a">New item · needs feasibility</Pill>}
          </>
        }
        meta={[{ label: 'Needed by', value: formatDate(d.required_by) }]}
        actions={
          <Button variant="primary" disabled={!quotable} onClick={() => setMake(true)}>
            {d.quotations.length ? 'Make another quotation' : 'Make quotation'}
          </Button>
        }
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>What the customer asked for</CardTitle>
          <Table rowKey={(l) => l.id} rows={d.lines} columns={[
            { key: 'i', header: 'Item', render: (l) => (l.item_id ? <b>{`${items.code(l.item_id)} · ${items.name(l.item_id)}`}</b> : <><b>New item</b> · <Link href={newItemHref(l)}>Add to item master</Link></>) },
            { key: 'd', header: 'Description', render: (l) => l.description },
            { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty, l.uom) },
          ]} />
        </Card>
        <Card flex={2}>
          <CardTitle>Quotations</CardTitle>
          {d.quotations.length ? (
            <Table rowKey={(q) => q.id} rows={d.quotations} onRowClick={(q) => router.push(`/sales/quotations/${q.id}`)} columns={[
              { key: 'n', header: 'Quotation', render: (q) => <b>{q.doc_no}</b> },
              { key: 'v', header: 'Value ₹', num: true, render: (q) => formatMoney(q.total_paise, { plain: true }) },
              { key: 's', header: 'Status', render: (q) => <StatusPill status={q.status} /> },
            ]} />
          ) : (
            <>
              <EmptyState title="Not quoted yet">Press Make quotation. The quote task for this enquiry closes when the quotation is sent.</EmptyState>
              <FieldBox label="Next step">Make quotation → send → record the customer&apos;s PO → sales order</FieldBox>
            </>
          )}
        </Card>
      </Row>
      <MakeQuotation e={d} open={make} onClose={() => setMake(false)} />
    </>
  );
}
