'use client';
/** Debit note document page: header, lines, and how it was set off against the bill. */
import { useParams, useRouter } from 'next/navigation';
import { Button, Card, CardTitle, DocHeader, EmptyState, FieldBox, Pill, Row, Table, formatDate, formatMoney, formatQty } from '@mahisys/ui';
import { useApi } from '@/lib/hooks';

interface Line { id: string; item_id: string; item_code?: string | null; item_name?: string | null; qty: string; rate_paise: string; gst_percent: string }
interface Note {
  id: string; doc_no: string; doc_date: string; kind: string; vendor_id: string; vendor_name?: string | null; vendor_invoice_no: string;
  taxable_paise: string; cgst_paise: string; sgst_paise: string; igst_paise: string; total_paise: string; paid_paise: string; status: string;
  custom?: { reason?: string; against?: string }; lines: Line[];
}
interface Against { id: string; doc_no: string; vendor_invoice_no: string; total_paise: string; paid_paise: string; tds_paise: string; status: string }

export default function DebitNotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const note = useApi<Note>(`/purchase/bills/${id}`);
  const against = useApi<Against>(note.data?.custom?.against ? `/purchase/bills/${note.data.custom.against}` : null);
  if (note.error) return <EmptyState title="Could not open this debit note">{(note.error as Error).message}</EmptyState>;
  if (!note.data) return <EmptyState title="Loading…" />;
  const n = note.data;
  if (n.kind !== 'debit_note') return <EmptyState title="This is not a debit note">It is a vendor bill; open it from Purchase.</EmptyState>;
  const adjusted = BigInt(n.paid_paise);
  const open = BigInt(n.total_paise) - adjusted;
  const intra = BigInt(n.igst_paise) === 0n;

  return (
    <>
      <DocHeader
        icon="DBN"
        title={`Debit note · ${n.doc_no}`}
        sub={`${n.vendor_name ?? 'Vendor'} · ${formatDate(n.doc_date)}${n.custom?.reason ? ` · ${n.custom.reason}` : ''}`}
        pills={<>{open > 0n ? <Pill tone="a">Open credit {formatMoney(open, { compact: true })}</Pill> : <Pill tone="g">Set off against bill</Pill>}<Pill tone="b">{intra ? 'CGST + SGST' : 'IGST'}</Pill></>}
        actions={<><Button onClick={() => router.push('/notes?tab=debit')}>All notes</Button>{against.data && <Button variant="primary" onClick={() => router.push(`/notes/debit/new?bill=${against.data!.id}`)}>Another debit note on {against.data.doc_no}</Button>}</>}
      />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          <CardTitle>Lines</CardTitle>
          <Table
            rowKey={(l) => l.id}
            rows={n.lines}
            columns={[
              { key: 'i', header: 'Item', render: (l) => <><b>{l.item_code ?? '—'}</b><small style={{ display: 'block', color: '#6B7499' }}>{l.item_name}</small></> },
              { key: 'q', header: 'Qty', num: true, render: (l) => formatQty(l.qty) },
              { key: 'r', header: 'Rate ₹', num: true, render: (l) => formatMoney(l.rate_paise, { plain: true }) },
              { key: 'g', header: 'GST', num: true, render: (l) => `${Number(l.gst_percent)}%` },
              { key: 't', header: 'Taxable ₹', num: true, render: (l) => formatMoney(BigInt(l.rate_paise) * BigInt(Math.round(Number(l.qty) * 10000)) / 10000n, { plain: true }) },
            ]}
            footer={
              <>
                {(intra ? [{ k: 'c', l: 'CGST input reversed', v: n.cgst_paise }, { k: 's', l: 'SGST input reversed', v: n.sgst_paise }] : [{ k: 'i', l: 'IGST input reversed', v: n.igst_paise }]).map((x) => (
                  <tr key={x.k}><td>{x.l}</td><td colSpan={3} /><td className="n">{formatMoney(x.v, { plain: true })}</td></tr>
                ))}
                <tr><td><b style={{ fontSize: 15 }}>Debit note total</b></td><td colSpan={3} /><td className="n"><b style={{ fontSize: 15 }}>{formatMoney(n.total_paise)}</b></td></tr>
              </>
            }
          />
        </Card>
        <Card flex={2}>
          <CardTitle>Set-off</CardTitle>
          {against.data ? (
            <>
              <FieldBox label="Against bill">{against.data.doc_no} · their invoice {against.data.vendor_invoice_no}</FieldBox>
              <FieldBox label="Bill total">{formatMoney(against.data.total_paise)}</FieldBox>
              <FieldBox label="Set off by this note">{formatMoney(adjusted)}</FieldBox>
              <FieldBox label="Bill still to pay">{formatMoney(BigInt(against.data.total_paise) - BigInt(against.data.tds_paise) - BigInt(against.data.paid_paise))}</FieldBox>
            </>
          ) : (
            <EmptyState title="Loading the bill…" />
          )}
          {open > 0n && <div className="note pa" style={{ marginTop: 10 }}>{formatMoney(open)} is credit due from {n.vendor_name ?? 'the vendor'}. Recover it in the next payment or ask for a refund.</div>}
        </Card>
      </Row>
    </>
  );
}
