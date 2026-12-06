'use client';
/** Admin tools on the settings page: HRMS sync and print template preview. */
import { useState } from 'react';
import { Button, FieldBox, Modal } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { istToday, useAction } from '@/lib/hooks';

interface SyncResult { employees: number; rostered: number; skipped: string[] }

export function HrmsSync({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [date, setDate] = useState(istToday());
  const [res, setRes] = useState<SyncResult | null>(null);
  const sync = useAction<void, SyncResult>(() => '/admin/hrms/sync', {
    body: () => ({ date }),
    invalidate: ['/admin'],
    success: (r) => `HRMS sync done: ${r.employees} employees, ${r.rostered} roster rows.`,
  });
  return (
    <Modal
      open={open}
      title="Sync from MahiSys HRMS"
      onClose={() => { setRes(null); onClose(); }}
      actions={<Button variant="primary" disabled={!/^\d{4}-\d{2}-\d{2}$/.test(date) || sync.isPending} onClick={() => sync.mutate(undefined, { onSuccess: setRes })}>{sync.isPending ? 'Syncing…' : 'Sync now'}</Button>}
    >
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>Brings in employees (with hourly cost for labour costing) and the shift roster for the day you choose. Employees are matched to users by mobile number.</div>
      <Field label="Roster for date" id="hr-d"><input id="hr-d" className="inp" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      {res && (
        <>
          <FieldBox label="Employees updated">{res.employees}</FieldBox>
          <FieldBox label="Roster rows saved">{res.rostered}</FieldBox>
          {res.skipped.length > 0 && <div className="note pa">{`Skipped ${res.skipped.length}: ${res.skipped.join(', ')}. These employees have no user with the same mobile number, or their plant code is unknown.`}</div>}
        </>
      )}
    </Modal>
  );
}

const SAMPLE: Record<string, unknown> = {
  invoice: {
    title: 'Tax Invoice',
    copy_label: 'Original for recipient',
    doc_no: 'INV/26-27/0001',
    doc_date: '01-12-2026',
    due_date: '31-12-2026',
    customer_po: 'PO/1234',
    seller: { legal_name: 'Your company', address: 'Plot 1, MIDC', state_name: 'Maharashtra', state_code: '27', gstin: '27AAAAA0000A1Z5', pincode: '410501' },
    buyer: { name: 'Sample customer', address: 'Pune', gstin: '27BBBBB0000B1Z5', state_code: '27', pincode: '411001' },
    place_of_supply: 'Maharashtra (27)',
    intra: true,
    lines: [{ description: 'Flange 80 NB', hsn: '7307', qty: '50', uom: 'NOS', rate: '1,700.00', taxable: '85,000.00', gst_rate: '18', amount: '85,000.00' }],
    totals: { taxable: '85,000.00', cgst: '7,650.00', sgst: '7,650.00', total: '1,00,300.00' },
    total_label: 'Total',
    total_words: 'Rupees one lakh three hundred only',
    jurisdiction: 'Pune',
  },
};

export function PrintPreview({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [docType, setDocType] = useState('invoice');
  const [text, setText] = useState(JSON.stringify(SAMPLE.invoice, null, 2));
  const [html, setHtml] = useState<string | null>(null);
  let data: unknown = null;
  let bad = false;
  try {
    data = JSON.parse(text);
  } catch {
    bad = true;
  }
  const preview = useAction<void, { html: string }>(() => `/admin/print/${encodeURIComponent(docType)}/preview`, { body: () => data });
  return (
    <Modal
      open={open}
      title="Print template preview"
      onClose={onClose}
      actions={<Button variant="primary" disabled={bad || !docType || preview.isPending} onClick={() => preview.mutate(undefined, { onSuccess: (r) => setHtml(r.html) })}>{preview.isPending ? 'Rendering…' : 'Preview'}</Button>}
    >
      <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>Fills the default template for a document type with sample data, to check the layout before printing.</div>
      <Field label="Document type" id="pp-t"><Select id="pp-t" value={docType} onChange={(v) => { setDocType(v); if (SAMPLE[v]) setText(JSON.stringify(SAMPLE[v], null, 2)); setHtml(null); }} options={[{ value: 'invoice', label: 'Tax invoice' }]} /></Field>
      <Field label="Sample data (JSON)" id="pp-d">
        <textarea id="pp-d" className="inp" rows={8} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }} aria-invalid={bad} />
      </Field>
      {bad && <div className="err" role="alert" style={{ marginTop: -6, marginBottom: 10 }}>The sample data is not valid JSON.</div>}
      {html !== null && (
        // sandbox with no permissions: template output is shown, never run.
        <iframe title="Print preview" sandbox="" srcDoc={html} style={{ width: '100%', height: 420, border: '1px solid #E2E6F0', borderRadius: 8, background: '#fff' }} />
      )}
    </Modal>
  );
}
