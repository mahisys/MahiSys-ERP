'use client';
/**
 * New / edit form for one master record (POST /masters/:entity, PUT /masters/:entity/:id).
 * Fields come from lib/masters.ts, which mirrors the API's zod schema. Mount it only while
 * open so its state starts fresh each time.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Modal, useToast } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { api, post } from '@/lib/api';
import { can, useLookup, useMe, usePlantId, type MasterRow } from '@/lib/hooks';
import { STATE_OPTIONS, UNITS, fromGstin, toBody, toFormValues, validateForm, type EntityDef, type FieldDef, type FormValues } from '@/lib/masters';

export function MasterForm({ def, row, prefill, onClose, onSaved }: { def: EntityDef; row?: MasterRow | null; prefill?: FormValues; onClose: () => void; onSaved?: (r: MasterRow) => void }) {
  const me = useMe();
  const plantId = usePlantId();
  const toast = useToast();
  const qc = useQueryClient();
  const editing = !!row;
  const hidden = can(me.data, def.key, 'view_cost') ? [] : def.fields.filter((f) => f.sensitive).map((f) => f.key);
  const [initial] = useState<FormValues>(() => toFormValues(def, row, plantId));
  const [v, setV] = useState<FormValues>(() => ({ ...initial, ...(row ? {} : prefill) }));
  const [tried, setTried] = useState(false);
  const wcs = useLookup('work_centre');
  const machines = useLookup('machine');
  const vendors = useLookup('vendor');
  const customers = useLookup('customer');
  const errors = validateForm(def, v, hidden);
  const body = toBody(def, v, editing ? initial : undefined, hidden);
  const changed = Object.keys(body).length > 0;

  const save = useMutation<MasterRow, Error, void>({
    mutationFn: () => (editing ? api<MasterRow>(`/masters/${def.key}/${row!.id}`, { method: 'PUT', body }) : post<MasterRow>(`/masters/${def.key}`, body)),
    onSuccess: (r) => {
      for (const p of [`/masters/${def.key}`, '/engineering']) qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith(p) });
      toast(`${def.label} ${r.code} ${editing ? 'updated' : 'added'}.`, 'ok');
      onSaved?.(r);
      onClose();
    },
    onError: (e) => toast(e.message, 'bad'),
  });

  const set = (key: string, value: string) => {
    const next = { ...v, [key]: value };
    if (key === 'gstin') {
      const g = fromGstin(value);
      if (g.state_code) next.state_code = g.state_code;
      if (g.pan && def.fields.some((f) => f.key === 'pan') && !v.pan) next.pan = g.pan;
    }
    setV(next);
  };

  const lookupRows = (f: FieldDef) => (f.lookup === 'work_centre' ? wcs.rows : f.lookup === 'machine' ? machines.rows.filter((m) => m.id !== row?.id) : f.lookup === 'vendor' ? vendors.rows : customers.rows);

  const control = (f: FieldDef) => {
    const id = `m-${def.key}-${f.key}`;
    const val = v[f.key] ?? '';
    switch (f.kind) {
      case 'select':
        return <Select id={id} value={val} onChange={(x) => set(f.key, x)} options={f.options ?? []} placeholder={f.required ? 'Choose…' : 'Not set'} />;
      case 'state':
        return <Select id={id} value={val} onChange={(x) => set(f.key, x)} options={STATE_OPTIONS} />;
      case 'plant':
        return <Select id={id} value={val} onChange={(x) => set(f.key, x)} options={(me.data?.plants ?? []).map((p) => ({ value: p.id, label: p.name }))} />;
      case 'lookup':
        return <Select id={id} value={val} onChange={(x) => set(f.key, x)} options={lookupRows(f).map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` }))} placeholder={f.nullable ? 'None' : 'Choose…'} />;
      case 'party':
        return (
          <Select
            id={id}
            value={val}
            onChange={(x) => set(f.key, x)}
            placeholder="None"
            options={[...vendors.rows.map((r) => ({ value: r.id, label: `Vendor · ${r.name}` })), ...customers.rows.map((r) => ({ value: r.id, label: `Customer · ${r.name}` }))]}
          />
        );
      case 'bool':
        return null;
      case 'textarea':
        return <textarea id={id} className="inp" rows={2} value={val} onChange={(e) => set(f.key, e.target.value)} />;
      case 'unit':
        return (
          <>
            <input id={id} className="inp" list={`${id}-list`} value={val} onChange={(e) => set(f.key, e.target.value.toUpperCase())} autoComplete="off" />
            <datalist id={`${id}-list`}>{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
          </>
        );
      case 'date':
        return <input id={id} className="inp" type="date" value={val} onChange={(e) => set(f.key, e.target.value)} />;
      case 'number':
      case 'money':
        return <input id={id} className="inp" inputMode="decimal" value={val} placeholder={f.placeholder ?? (f.kind === 'money' ? '0.00' : '0')} onChange={(e) => set(f.key, e.target.value)} />;
      case 'int':
        return <input id={id} className="inp" inputMode="numeric" value={val} placeholder={f.placeholder ?? '0'} onChange={(e) => set(f.key, e.target.value.replace(/\D/g, ''))} />;
      default:
        return (
          <input
            id={id}
            className="inp"
            type={f.kind === 'email' ? 'email' : 'text'}
            value={val}
            placeholder={f.placeholder}
            onChange={(e) => set(f.key, f.kind === 'gstin' ? e.target.value.toUpperCase() : e.target.value)}
          />
        );
    }
  };

  const shown = def.fields.filter((f) => !hidden.includes(f.key));
  const ok = Object.keys(errors).length === 0;

  return (
    <Modal
      open
      title={editing ? `Edit ${def.label.toLowerCase()} · ${row!.code}` : `New ${def.label.toLowerCase()}`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={save.isPending || (editing && !changed)}
            onClick={() => {
              setTried(true);
              if (ok) save.mutate();
            }}
          >
            {save.isPending ? 'Saving…' : editing ? 'Save changes' : `Add ${def.label.toLowerCase()}`}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 12 }}>
        {shown.map((f) =>
          f.kind === 'bool' ? (
            <label key={f.key} style={{ flex: '1 1 100%', display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, marginBottom: 12 }}>
              <input type="checkbox" checked={v[f.key] === 'true'} onChange={(e) => set(f.key, e.target.checked ? 'true' : 'false')} />
              {f.label}
            </label>
          ) : (
            <div key={f.key} style={{ flex: f.kind === 'textarea' || f.key === 'name' ? '1 1 100%' : '1 1 180px', minWidth: 0 }}>
              <Field label={`${f.label}${f.required ? ' *' : ''}`} id={`m-${def.key}-${f.key}`}>
                {control(f)}
                {tried && errors[f.key] ? <div className="err" style={{ marginTop: 4 }}>{errors[f.key]}</div> : f.help ? <div className="sub" style={{ fontSize: 12 }}>{f.help}</div> : null}
              </Field>
            </div>
          ),
        )}
      </div>
      {tried && !ok && <div className="err">Fix the fields marked above, then save again.</div>}
    </Modal>
  );
}
