'use client';
/**
 * Import from Excel/CSV (GET /imports/templates, POST /imports/:kind). The API checks
 * every row first and writes nothing unless the whole file is valid.
 */
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardTitle, EmptyState, Pill, Table, useToast } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { post } from '@/lib/api';
import { useApi, useLookup } from '@/lib/hooks';
import { IMPORT_KINDS, csvDataRows, type ImportResult, type ImportTemplate } from '@/lib/masters';

function saveText(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportPanel({ canImport }: { canImport: boolean }) {
  const templates = useApi<Record<string, ImportTemplate>>('/imports/templates', undefined, { staleTime: 10 * 60_000 });
  const warehouses = useLookup('warehouse');
  const toast = useToast();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState('items');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileErr, setFileErr] = useState('');
  const [busy, setBusy] = useState<'check' | 'import' | null>(null);
  const [result, setResult] = useState<(ImportResult & { dry: boolean }) | null>(null);
  const meta = IMPORT_KINDS.find((k) => k.key === kind)!;
  const tpl = templates.data?.[kind];

  const pick = async (f: File | undefined) => {
    setResult(null);
    setFileErr('');
    setFile(null);
    if (!f) return;
    if (/\.(xlsx?|ods)$/i.test(f.name)) return setFileErr('This is an Excel file. In Excel use File → Save As → “CSV (Comma delimited)”, then choose the .csv file here.');
    if (f.size > 4_500_000) return setFileErr('This file is too large. Split it into files under 4 MB.');
    setFile({ name: f.name, text: await f.text() });
  };

  const run = async (dry: boolean) => {
    if (!file) return;
    setBusy(dry ? 'check' : 'import');
    try {
      const r = await post<ImportResult>(`/imports/${kind}`, { csv: file.text, dry_run: dry });
      setResult({ ...r, dry });
      if (r.ok && !dry) {
        toast(`${r.total} ${meta.label.toLowerCase()} row${r.total === 1 ? '' : 's'} imported.`, 'ok');
        for (const p of ['/masters', '/stores', '/engineering']) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith(p) });
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      } else if (!r.ok) toast(`The file has ${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}. Nothing was imported.`, 'bad');
    } catch (e) {
      setResult(null);
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card flex={2}>
        <CardTitle>Import from Excel / CSV</CardTitle>
        <Field label="What are you importing?" id="imp-kind">
          <Select
            id="imp-kind"
            value={kind}
            onChange={(k) => {
              setKind(k || 'items');
              setResult(null);
            }}
            options={IMPORT_KINDS.map((k) => ({ value: k.key, label: k.label }))}
          />
        </Field>
        <div className="note" style={{ marginBottom: 12 }}>
          <b>1.</b> Download the template and fill it in Excel. <b>2.</b> Save it as CSV. <b>3.</b> Choose the file and press <b>Check file</b>, then <b>Import</b>. If any row has a problem, nothing is imported.
        </div>
        <div className="lbl">Columns (* must be filled)</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {(tpl?.columns ?? []).map((c) => (
            <Pill key={c} tone={c.endsWith('*') ? 'b' : 'n'}>{c}</Pill>
          ))}
          {templates.error && <span className="err">{(templates.error as Error).message}</span>}
        </div>
        <div className="sub" style={{ fontSize: 13, marginBottom: 6 }}>{meta.help}</div>
        <div className="sub" style={{ fontSize: 12.5, marginBottom: 12, overflowWrap: 'anywhere' }}>
          Example row: <code>{meta.example}</code>
        </div>
        {kind === 'opening_stock' && warehouses.rows.length > 0 && (
          <div className="sub" style={{ fontSize: 12.5, marginBottom: 12, overflowWrap: 'anywhere' }}>
            Warehouse codes: {warehouses.rows.map((w) => w.code).join(', ')}
          </div>
        )}
        <Button disabled={!tpl} onClick={() => tpl && saveText(`${tpl.csv}\r\n`, `${kind}-template.csv`)}>
          Download template
        </Button>
        {canImport ? (
          <>
            <div style={{ marginTop: 16 }}>
              <Field label="CSV file" id="imp-file">
                <input ref={fileRef} id="imp-file" className="inp" type="file" accept=".csv,text/csv,.xlsx,.xls" onChange={(e) => pick(e.target.files?.[0])} />
              </Field>
            </div>
            {fileErr && <div className="err" style={{ marginBottom: 10 }}>{fileErr}</div>}
            {file && <div className="sub" style={{ fontSize: 13, marginBottom: 10 }}>{file.name}: {csvDataRows(file.text)} data row(s)</div>}
            <div className="btns" style={{ flexWrap: 'wrap' }}>
              <Button disabled={!file || busy !== null} onClick={() => run(true)}>{busy === 'check' ? 'Checking…' : 'Check file'}</Button>
              <Button variant="primary" disabled={!file || busy !== null} onClick={() => run(false)}>{busy === 'import' ? 'Importing…' : 'Import'}</Button>
            </div>
          </>
        ) : (
          <div className="note pa" style={{ marginTop: 12 }}>You can download templates, but importing needs import permission. Ask your administrator.</div>
        )}
      </Card>
      <Card flex={3}>
        <CardTitle>Result</CardTitle>
        {!result ? (
          <EmptyState title="No file checked yet">Choose a file and press Check file to see any problems row by row.</EmptyState>
        ) : result.ok ? (
          <div className="note pg">
            {result.dry ? `All ${result.total} row(s) are correct. Press Import to save them.` : `Done. ${result.total} row(s) imported.`}
          </div>
        ) : (
          <>
            <div className="note pr" style={{ marginBottom: 10 }}>
              {result.errors.length} problem(s) in {result.total} row(s). Nothing was imported. Fix these rows in the file and check again.
            </div>
            <Table
              rowKey={(e) => `${e.row}-${e.field}-${e.message}`}
              rows={result.errors}
              columns={[
                { key: 'r', header: 'Row', num: true, render: (e) => e.row },
                { key: 'f', header: 'Column', render: (e) => <b>{e.field}</b> },
                { key: 'm', header: 'Problem', render: (e) => e.message },
              ]}
            />
          </>
        )}
      </Card>
    </>
  );
}
