'use client';
import { useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, FieldBox, KpiCard, Modal, PageHeader, Pill, Row, Table, Tabs, formatDate } from '@mahisys/ui';
import { Field } from '@/components/Field';
import { addDaysStr, can, istToday, useAction, useApi, useMe } from '@/lib/hooks';
import { HrmsSync, PrintPreview } from './tools';
import { editorText, formatSettingValue, groupSettings, parseSettingInput, settingLabel, valueKind, type SettingKey, type SettingRow } from '@/lib/settings';

const preStyle = { margin: 0, fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.45, whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const };

function Value({ v, max }: { v: unknown; max?: number }) {
  const t = formatSettingValue(v);
  return typeof v === 'object' && v !== null ? <pre style={{ ...preStyle, maxHeight: max, overflow: max ? 'auto' : undefined }}>{t}</pre> : <b>{t}</b>;
}

function VerifyPill({ row }: { row: SettingRow }) {
  return row.needs_verification ? <Pill tone="a" title="Seeded from the law as we read it; have your CA confirm before relying on it">Needs CA verification</Pill> : <Pill tone="n">In force</Pill>;
}

export default function SettingsPage() {
  const me = useMe();
  const today = istToday();
  const q = useApi<SettingRow[]>('/admin/settings');
  const groups = useMemo(() => groupSettings(q.data ?? [], today), [q.data, today]);
  const keys = groups.flatMap((g) => g.keys);
  const [tab, setTab] = useState<string>('all');
  const [selKey, setSelKey] = useState<string | null>(null);
  const [onlyVerify, setOnlyVerify] = useState(false);
  const [tool, setTool] = useState<'hrms' | 'print' | null>(null);
  const [edit, setEdit] = useState<{ key: string; text: string; effective_from: string; note: string; bool?: boolean } | null>(null);

  const needVerify = keys.filter((k) => k.current.needs_verification);
  const scheduled = keys.filter((k) => k.upcoming.length > 0);
  const lastChange = (q.data ?? []).reduce<string | null>((m, r) => (!m || r.created_at > m ? r.created_at : m), null);
  const shownGroups = groups.filter((g) => tab === 'all' || g.prefix === tab).map((g) => ({ ...g, keys: g.keys.filter((k) => !onlyVerify || k.current.needs_verification) })).filter((g) => g.keys.length);
  const sel: SettingKey | undefined = keys.find((k) => k.key === selKey) ?? shownGroups[0]?.keys[0];
  const canEdit = can(me.data, 'setting', 'edit');

  const editing = edit ? keys.find((k) => k.key === edit.key) : undefined;
  const kind = editing ? valueKind(editing.current.value) : 'string';
  const parsed = edit ? (kind === 'boolean' ? ({ ok: true, value: !!edit.bool } as const) : parseSettingInput(edit.text, kind)) : null;
  const dateOk = !!edit && /^\d{4}-\d{2}-\d{2}$/.test(edit.effective_from);

  const save = useAction<void>(() => '/admin/settings', {
    body: () => ({ key: edit!.key, value: parsed && parsed.ok ? parsed.value : null, effective_from: edit!.effective_from, note: edit!.note.trim() || undefined }),
    invalidate: ['/admin/settings'],
    success: 'New version saved.',
  });

  const openEdit = (k: SettingKey) => setEdit({ key: k.key, text: editorText(k.current.value), bool: k.current.value === true, effective_from: addDaysStr(today, 1), note: '' });

  return (
    <>
      <PageHeader
        title="Company settings"
        sub="Tax rates, thresholds and tolerances. Every change is saved as a new version with an effective-from date."
        actions={
          <>
            <Button onClick={() => setOnlyVerify((v) => !v)} aria-pressed={onlyVerify}>
              {onlyVerify ? 'Show all settings' : 'Show only those needing CA check'}
            </Button>
            {can(me.data, 'print_template', 'view') && <Button onClick={() => setTool('print')}>Print preview</Button>}
            {canEdit && <Button onClick={() => setTool('hrms')}>Sync from HRMS</Button>}
          </>
        }
      />
      <Row>
        <KpiCard label="Settings" value={keys.length} tone="b" note={`${groups.length} groups`} />
        <KpiCard label="Need CA verification" value={needVerify.length} tone={needVerify.length ? 'a' : 'g'} note={needVerify.length ? `${needVerify.length} setting${needVerify.length === 1 ? '' : 's'} need CA verification` : 'All confirmed'} />
        <KpiCard label="Scheduled changes" value={scheduled.length} tone="b" note={scheduled[0] ? `${settingLabel(scheduled[0].key)} from ${formatDate(scheduled[0].upcoming[0].effective_from)}` : 'None pending'} />
        <KpiCard label="Last change" value={lastChange ? formatDate(lastChange) : '—'} tone="m" note="Recorded in the audit log" />
      </Row>
      <Tabs<string> tabs={[{ key: 'all', label: 'All' }, ...groups.map((g) => ({ key: g.prefix, label: g.label }))]} value={tab} onChange={setTab} />
      <Row style={{ flex: 1 }}>
        <Card flex={3}>
          {q.error ? (
            <EmptyState title="Could not load settings">{(q.error as Error).message}</EmptyState>
          ) : shownGroups.length === 0 ? (
            <EmptyState title={q.isLoading ? 'Loading…' : 'No settings here'} />
          ) : (
            shownGroups.map((g, gi) => (
              <div key={g.prefix} style={{ marginTop: gi ? 18 : 0 }}>
                <CardTitle>{g.label}</CardTitle>
                <div className="stack-sm">
                <Table<SettingKey>
                  rowKey={(k) => k.key}
                  rows={g.keys}
                  onRowClick={(k) => setSelKey(k.key)}
                  selectedKey={sel?.key}
                  columns={[
                    { key: 'k', header: 'Setting', width: '30%', render: (k) => <><b>{settingLabel(k.key)}</b><div className="m" style={{ fontSize: 12 }}>{k.key}</div></> },
                    { key: 'v', header: 'Current value', width: '34%', render: (k) => <Value v={k.current.value} max={132} /> },
                    { key: 'f', header: 'Effective from', width: 130, render: (k) => <span style={{ whiteSpace: 'nowrap' }}>{formatDate(k.current.effective_from)}{k.upcoming.length ? <div className="b" style={{ fontSize: 12 }}>{`Changes ${formatDate(k.upcoming[0].effective_from)}`}</div> : null}</span> },
                    { key: 's', header: 'Status', width: 180, render: (k) => <VerifyPill row={k.current} /> },
                  ]}
                />
                </div>
              </div>
            ))
          )}
        </Card>
        <Card flex={2}>
          {!sel ? (
            <CardTitle>Details</CardTitle>
          ) : (
            <>
              <CardTitle action={canEdit ? 'Change' : undefined} onAction={() => openEdit(sel)}>{settingLabel(sel.key)}</CardTitle>
              <div className="sub" style={{ marginTop: -8, marginBottom: 12 }}>{sel.key}</div>
              {sel.current.needs_verification && (
                <div className="note pa" style={{ marginBottom: 12 }}>
                  <b>Needs CA verification.</b> This value was seeded from the rules as we understand them. Ask your chartered accountant to confirm it, then record the confirmed value with “Change”.
                </div>
              )}
              <FieldBox label={`In force since ${formatDate(sel.current.effective_from)}`}>
                <Value v={sel.current.value} />
              </FieldBox>
              {sel.current.note && <FieldBox label="Note">{sel.current.note}</FieldBox>}
              {sel.upcoming.map((r) => (
                <FieldBox key={r.id} label={`Scheduled from ${formatDate(r.effective_from)}`}>
                  <Value v={r.value} />
                </FieldBox>
              ))}
              <div className="lbl" style={{ marginTop: 6 }}>Earlier versions</div>
              {sel.history.length === 0 ? (
                <div className="sub" style={{ marginTop: 0 }}>No earlier versions.</div>
              ) : (
                sel.history.map((r) => (
                  <div key={r.id} className="li" style={{ alignItems: 'flex-start', gap: 12 }}>
                    <span style={{ minWidth: 0 }}>
                      <Value v={r.value} max={96} />
                      {r.note && <small>{r.note}</small>}
                    </span>
                    <span className="m" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>from {formatDate(r.effective_from)}</span>
                  </div>
                ))
              )}
              {canEdit && (
                <Button variant="primary" style={{ marginTop: 14 }} onClick={() => openEdit(sel)}>
                  Change value
                </Button>
              )}
            </>
          )}
        </Card>
      </Row>

      <HrmsSync open={tool === 'hrms'} onClose={() => setTool(null)} />
      <PrintPreview open={tool === 'print'} onClose={() => setTool(null)} />

      <Modal
        open={!!edit && !!editing}
        title={editing ? `Change ${settingLabel(editing.key)}` : 'Change setting'}
        onClose={() => setEdit(null)}
        actions={
          <Button variant="primary" disabled={!parsed?.ok || !dateOk || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setSelKey(edit!.key); setEdit(null); } })}>
            {save.isPending ? 'Saving…' : 'Save new version'}
          </Button>
        }
      >
        {edit && editing && (
          <>
            <FieldBox label={`Current value (from ${formatDate(editing.current.effective_from)})`}>
              <Value v={editing.current.value} max={120} />
            </FieldBox>
            {kind === 'object' ? (
              <Field label="New value (JSON)" id="st-val">
                <textarea id="st-val" className="inp" rows={Math.min(14, Math.max(5, edit.text.split('\n').length + 1))} spellCheck={false} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13 }} aria-invalid={!parsed?.ok} />
              </Field>
            ) : kind === 'boolean' ? (
              <Field label="New value" id="st-val">
                <select id="st-val" className="inp" value={edit.bool ? 'true' : 'false'} onChange={(e) => setEdit({ ...edit, bool: e.target.value === 'true' })}>
                  <option value="true">Yes</option>
                  <option value="false">No</option>
                </select>
              </Field>
            ) : (
              <Field label="New value" id="st-val">
                <input id="st-val" className="inp" inputMode={kind === 'number' ? 'decimal' : undefined} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} aria-invalid={!parsed?.ok} />
              </Field>
            )}
            {parsed && !parsed.ok && <div className="err" role="alert" style={{ marginTop: -6, marginBottom: 10 }}>{parsed.error}</div>}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 160px' }}>
                <Field label="Effective from" id="st-from">
                  <input id="st-from" className="inp" type="date" value={edit.effective_from} onChange={(e) => setEdit({ ...edit, effective_from: e.target.value })} />
                </Field>
              </div>
              <div style={{ flex: '2 1 200px' }}>
                <Field label="Note (for example the notification or CA advice)" id="st-note">
                  <input id="st-note" className="inp" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} />
                </Field>
              </div>
            </div>
            {edit.effective_from && edit.effective_from < today && <div className="note pa">This date is in the past. Check with accounts before back-dating a tax setting.</div>}
          </>
        )}
      </Modal>
    </>
  );
}
