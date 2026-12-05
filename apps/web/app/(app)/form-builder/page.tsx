'use client';
import { useState } from 'react';
import { Button, Card, CardTitle, EmptyState, FieldBox, PageHeader, Pill } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { useAction, useApi } from '@/lib/hooks';
import { LayoutEditor } from './LayoutEditor';

interface FieldDef { id: string; entity_type: string; key: string; label: string; type: string; required: boolean; searchable: boolean; options: unknown; sort_order: number }

const ENTITIES = ['item', 'customer', 'vendor', 'sales_order', 'purchase_order', 'grn', 'work_order', 'invoice', 'ncr'];
const TYPES = [
  { t: 'text', s: 'Short text' },
  { t: 'number', s: 'Quantity or amount' },
  { t: 'date', s: 'Calendar date' },
  { t: 'dropdown', s: 'Pick from a list' },
  { t: 'lookup', s: 'Link to a master' },
  { t: 'checkbox', s: 'Yes / no' },
  { t: 'file', s: 'Photo or document' },
  { t: 'formula', s: 'Calculated' },
];

/** Builder page pattern (SPEC §13.3 pattern 5) for custom fields on any document or master. */
export default function FormBuilderPage() {
  const [entity, setEntity] = useState('item');
  const [sel, setSel] = useState<string | null>(null);
  const [nf, setNf] = useState({ type: 'text', label: '', key: '', required: false, searchable: false });
  const [extra, setExtra] = useState('');
  const choices = extra.split(',').map((x) => x.trim()).filter(Boolean);
  const fields = useApi<FieldDef[]>(`/admin/fields/${entity}`);
  const add = useAction<void>(() => '/admin/fields', {
    body: () => ({ entity_type: entity, ...nf, key: nf.key || nf.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), ...(nf.type === 'dropdown' ? { options: { values: choices } } : nf.type === 'formula' ? { options: { expression: extra.trim() } } : {}) }),
    invalidate: ['/admin/fields'],
    success: 'Field added. It is available in forms, lists, filters, print templates and workflows.',
  });
  const cur = fields.data?.find((f) => f.id === sel);
  return (
    <>
      <PageHeader title={`Form builder · ${entity.replace(/_/g, ' ')}`} sub="Custom fields are stored with the document and can be used in lists, filters, print templates, workflows and reports" actions={<select className="inp" style={{ width: 200 }} aria-label="Document type" value={entity} onChange={(e) => { setEntity(e.target.value); setSel(null); }}>{ENTITIES.map((e) => <option key={e} value={e}>{e.replace(/_/g, ' ')}</option>)}</select>} />
      <div className="row" style={{ flex: 1 }}>
        <Card style={{ width: 210, flex: 'none' }}>
          <CardTitle>Field types</CardTitle>
          {TYPES.map((t) => (
            <div key={t.t} className={`fld pick`} onClick={() => setNf({ ...nf, type: t.t })} style={nf.type === t.t ? { borderColor: '#1800AD' } : undefined}>
              <b>{t.t.charAt(0).toUpperCase() + t.t.slice(1)}</b>
              <small style={{ marginBottom: 0 }}>{t.s}</small>
            </div>
          ))}
        </Card>
        <div className="canvas f3">
          {(fields.data ?? []).length === 0 && <EmptyState title={fields.isLoading ? 'Loading…' : 'No custom fields yet'}>Pick a type on the left and name the field on the right.</EmptyState>}
          {(fields.data ?? []).map((f, i) => (
            <div key={f.id}>
              {i > 0 && <div className="conn" />}
              <button className={`card blk${sel === f.id ? ' sel' : ''}`} style={{ width: '100%', textAlign: 'left' }} onClick={() => setSel(f.id)}>
                <Pill tone="b">{f.type.toUpperCase()}</Pill>
                <div><b>{f.label}</b><div className="sub" style={{ margin: '2px 0 0', fontSize: 13 }}>{`custom.${f.key}${f.required ? ' · required' : ''}${f.searchable ? ' · searchable' : ''}`}</div></div>
              </button>
            </div>
          ))}
        </div>
        <Card flex={1} style={{ minWidth: 280 }}>
          {cur ? (
            <>
              <CardTitle>{`Selected: ${cur.label}`}</CardTitle>
              <FieldBox label="Key">{`custom.${cur.key}`}</FieldBox>
              <FieldBox label="Type">{cur.type}</FieldBox>
              <FieldBox label="Required">{cur.required ? 'Yes' : 'No'}</FieldBox>
              <FieldBox label="Searchable">{cur.searchable ? 'Yes · indexed' : 'No'}</FieldBox>
              <Button onClick={() => setSel(null)}>Add another field</Button>
            </>
          ) : (
            <>
              <CardTitle>New field</CardTitle>
              <Field label="Type" id="f-t"><Select id="f-t" value={nf.type} onChange={(v) => setNf({ ...nf, type: v })} options={TYPES.map((t) => ({ value: t.t, label: t.s }))} /></Field>
              <Field label="Label" id="f-l"><input id="f-l" className="inp" value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} placeholder="For example: Customer drawing no." /></Field>
              {nf.type === 'dropdown' && <Field label="Choices (separate with commas)" id="f-o"><input id="f-o" className="inp" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="For example: Red, Green, Blue" /></Field>}
              {nf.type === 'formula' && <Field label="Formula (other field keys with + - * /)" id="f-x"><input id="f-x" className="inp" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="For example: length * width" /></Field>}
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={nf.required} onChange={(e) => setNf({ ...nf, required: e.target.checked })} /> Required</label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={nf.searchable} onChange={(e) => setNf({ ...nf, searchable: e.target.checked })} /> Searchable</label>
              <Button variant="primary" disabled={nf.label.length < 2 || (nf.type === 'dropdown' && choices.length < 2) || (nf.type === 'formula' && !extra.trim()) || add.isPending} onClick={() => add.mutate(undefined, { onSuccess: () => { setNf({ ...nf, label: '', key: '' }); setExtra(''); } })}>Add field</Button>
            </>
          )}
        </Card>
      </div>
      <LayoutEditor key={entity} entity={entity} fields={(fields.data ?? []).map((f) => ({ key: f.key, label: f.label }))} />
    </>
  );
}
