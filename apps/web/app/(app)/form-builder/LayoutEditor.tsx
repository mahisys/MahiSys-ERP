'use client';
/**
 * Form layout editor: arrange custom fields into sections (PUT /admin/forms/:entity).
 * Layout shape: { sections: [{ title, columns, fields: ['custom.<key>'] }] }; each save is a new version.
 */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardTitle, EmptyState, Pill, useToast } from '@mahisys/ui';
import { Select } from '@/components/Field';
import { api } from '@/lib/api';
import { can, useApi, useMe } from '@/lib/hooks';

interface Section { title: string; columns: number; fields: string[] }
interface SavedLayout { id: string; role_code: string | null; version: number; layout: { sections?: Section[] } | null }
interface Role { code: string; name: string }

export function LayoutEditor({ entity, fields }: { entity: string; fields: { key: string; label: string }[] }) {
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const saved = useApi<SavedLayout | null>(`/admin/forms/${entity}`);
  const roles = useApi<Role[]>('/admin/roles', undefined, { staleTime: 10 * 60_000 });
  const [role, setRole] = useState('');
  const [sections, setSections] = useState<Section[]>([]);
  const [pick, setPick] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const s = saved.data?.layout?.sections;
    setSections(Array.isArray(s) && s.length ? s.map((x) => ({ title: String(x.title ?? ''), columns: Number(x.columns) === 2 ? 2 : 1, fields: Array.isArray(x.fields) ? x.fields.map(String) : [] })) : [{ title: 'Details', columns: 2, fields: [] }]);
  }, [saved.data, entity]);

  const label = (ref: string) => fields.find((f) => `custom.${f.key}` === ref)?.label ?? ref;
  const placed = new Set(sections.flatMap((s) => s.fields));
  const free = fields.filter((f) => !placed.has(`custom.${f.key}`));
  const set = (i: number, s: Partial<Section>) => setSections(sections.map((x, j) => (j === i ? { ...x, ...s } : x)));
  const move = (i: number, k: number, d: -1 | 1) => {
    const f = [...sections[i].fields];
    const t = k + d;
    if (t < 0 || t >= f.length) return;
    [f[k], f[t]] = [f[t], f[k]];
    set(i, { fields: f });
  };
  const canEdit = can(me.data, 'form_layout', 'edit');
  const problem = sections.some((s) => !s.title.trim()) ? 'Give every section a title.' : null;

  async function save() {
    setBusy(true);
    try {
      const r = await api<SavedLayout>(`/admin/forms/${entity}`, { method: 'PUT', body: { role_code: role || null, layout: { sections: sections.map((s) => ({ ...s, title: s.title.trim() })) } } });
      await qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith('/admin/forms') });
      toast(`Layout saved as version ${r.version}${role ? ` for ${roles.data?.find((x) => x.code === role)?.name ?? role}` : ''}.`, 'ok');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card style={{ marginTop: 16 }}>
      <CardTitle action={saved.data ? `Version ${saved.data.version}${saved.data.role_code ? ` · ${saved.data.role_code.replace(/_/g, ' ')}` : ''}` : 'Not saved yet'}>Form layout</CardTitle>
      <div className="sub" style={{ marginTop: -6, marginBottom: 12 }}>Put the custom fields into sections in the order people fill them. Leave the role empty for everyone, or pick a role for a layout only they see.</div>
      {fields.length === 0 && <EmptyState title="No custom fields to arrange">Add a field above first.</EmptyState>}
      {sections.map((s, i) => (
        <div key={i} className="card" style={{ padding: 12, marginBottom: 10, boxShadow: 'none' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <input className="inp" style={{ flex: '3 1 160px', minWidth: 0 }} aria-label={`Section ${i + 1} title`} value={s.title} onChange={(e) => set(i, { title: e.target.value })} placeholder="Section title" disabled={!canEdit} />
            <select className="inp" style={{ flex: '1 1 110px', minWidth: 0 }} aria-label={`Section ${i + 1} columns`} value={s.columns} onChange={(e) => set(i, { columns: Number(e.target.value) })} disabled={!canEdit}>
              <option value={1}>1 column</option>
              <option value={2}>2 columns</option>
            </select>
            {canEdit && <Button small disabled={sections.length <= 1} onClick={() => setSections(sections.filter((_, j) => j !== i))}>Remove section</Button>}
          </div>
          {s.fields.length === 0 && <div className="sub" style={{ margin: '4px 0 8px' }}>No fields in this section yet.</div>}
          {s.fields.map((ref, k) => (
            <div key={ref} className="li" style={{ gap: 8 }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{label(ref)} {!fields.some((f) => `custom.${f.key}` === ref) && <Pill tone="a">Unknown field</Pill>}</span>
              {canEdit && (
                <span style={{ display: 'flex', gap: 4, flex: 'none' }}>
                  <Button small disabled={k === 0} onClick={() => move(i, k, -1)} aria-label={`Move ${label(ref)} up`}>↑</Button>
                  <Button small disabled={k === s.fields.length - 1} onClick={() => move(i, k, 1)} aria-label={`Move ${label(ref)} down`}>↓</Button>
                  <Button small onClick={() => set(i, { fields: s.fields.filter((x) => x !== ref) })} aria-label={`Remove ${label(ref)}`}>✕</Button>
                </span>
              )}
            </div>
          ))}
          {canEdit && free.length > 0 && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                <Select id={`ls-add-${i}`} value={pick[i] ?? ''} onChange={(v) => setPick({ ...pick, [i]: v })} options={free.map((f) => ({ value: `custom.${f.key}`, label: f.label }))} placeholder="Add a field…" />
              </div>
              <Button small disabled={!pick[i]} onClick={() => { set(i, { fields: [...s.fields, pick[i]] }); setPick({ ...pick, [i]: '' }); }}>Add</Button>
            </div>
          )}
        </div>
      ))}
      {canEdit && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="link" style={{ fontSize: 13.5 }} onClick={() => setSections([...sections, { title: '', columns: 1, fields: [] }])}>+ Add section</button>
          <span style={{ flex: 1 }} />
          <select className="inp" style={{ width: 200, maxWidth: '100%' }} aria-label="Layout for role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">Everyone (default)</option>
            {(roles.data ?? []).filter((r) => !['customer', 'vendor'].includes(r.code)).map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
          </select>
          <Button variant="primary" disabled={busy || !!problem} title={problem ?? undefined} onClick={save}>{busy ? 'Saving…' : 'Save layout'}</Button>
        </div>
      )}
    </Card>
  );
}
