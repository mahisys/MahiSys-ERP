'use client';
/** Customer and vendor portal logins: create, deactivate, reset password. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardTitle, EmptyState, Modal, Pill, Table, formatDate, useToast } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { api } from '@/lib/api';
import { can, useAction, useApi, useLookup, useMe } from '@/lib/hooks';
import { portalLoginProblem } from '@/lib/portalLogins';

interface PortalUser { id: string; name: string; email: string | null; mobile: string | null; realm?: string; party_id?: string | null; active: boolean; last_login_at: string | null }
type Realm = 'customer' | 'vendor';

const half = { flex: '1 1 160px', minWidth: 0 } as const;
const LOCALES = [{ value: 'en', label: 'English' }, { value: 'mr', label: 'मराठी (Marathi)' }, { value: 'hi', label: 'हिन्दी (Hindi)' }];

export function PortalLogins() {
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const users = useApi<PortalUser[]>('/admin/users/all');
  const customers = useLookup('customer');
  const vendors = useLookup('vendor');
  const rows = (users.data ?? []).filter((u) => u.realm === 'customer' || u.realm === 'vendor').sort((a, b) => a.name.localeCompare(b.name));
  const empty = { realm: 'customer' as Realm, party_id: '', name: '', email: '', mobile: '', password: '', locale: 'en' };
  const [f, setF] = useState(empty);
  const [creating, setCreating] = useState(false);
  const [reset, setReset] = useState<{ u: PortalUser; pw: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canCreate = can(me.data, 'user', 'create');
  const canEdit = can(me.data, 'user', 'edit');
  const party = (u: PortalUser) => (u.realm === 'customer' ? customers.name(u.party_id) : vendors.name(u.party_id));
  const problem = portalLoginProblem(f);

  const create = useAction<void, { name: string; party_name: string }>(() => '/admin/portal-users', {
    body: () => ({ realm: f.realm, party_id: f.party_id, name: f.name.trim(), email: f.email.trim() || undefined, mobile: f.mobile.trim() || undefined, password: f.password || undefined, locale: f.locale }),
    invalidate: ['/admin/users'],
    success: (r) => `Portal login for ${r.name} (${r.party_name}) created. Share the sign-in details privately.`,
  });

  async function update(id: string, body: Record<string, unknown>, msg: string) {
    setBusy(true);
    try {
      await api(`/admin/users/${id}`, { method: 'PUT', body });
      await qc.invalidateQueries({ predicate: (x) => typeof x.queryKey[0] === 'string' && (x.queryKey[0] as string).startsWith('/admin/users') });
      toast(msg, 'ok');
      return true;
    } catch (e) {
      toast((e as Error).message, 'bad');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const parties = f.realm === 'customer' ? customers.rows : vendors.rows;
  return (
    <Card style={{ marginTop: 16 }}>
      <CardTitle action={canCreate ? '+ Portal login' : undefined} onAction={() => { setF(empty); setCreating(true); }}>Portal logins</CardTitle>
      <div className="sub" style={{ marginTop: -6, marginBottom: 10 }}>Customers see their orders, invoices, statement and test certificates. Vendors see their POs, RFQs, bills and job-work challans. They never see anything else.</div>
      <div className="stack-sm">
        <Table
          rowKey={(u) => u.id}
          rows={rows}
          empty={<EmptyState title={users.isLoading ? 'Loading…' : 'No portal logins yet'}>{canCreate ? 'Use “+ Portal login” to give a customer or vendor access.' : undefined}</EmptyState>}
          columns={[
            { key: 'n', header: 'Name', render: (u) => <b style={{ whiteSpace: 'nowrap' }}>{u.name}</b> },
            { key: 'p', header: 'Customer / vendor', render: (u) => <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><Pill tone={u.realm === 'customer' ? 'b' : 'c'}>{u.realm === 'customer' ? 'Customer' : 'Vendor'}</Pill>{party(u)}</span> },
            { key: 's', header: 'Signs in with', render: (u) => [u.email, u.mobile ? `${u.mobile} (OTP)` : null].filter(Boolean).join(' · ') || '—' },
            { key: 'l', header: 'Last sign-in', render: (u) => (u.last_login_at ? formatDate(u.last_login_at) : <span className="m">Never</span>) },
            { key: 'a', header: 'Status', render: (u) => (u.active ? <Pill tone="g">Active</Pill> : <Pill tone="n">Deactivated</Pill>) },
            {
              key: 'x',
              header: '',
              render: (u) =>
                canEdit ? (
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <Button small onClick={() => setReset({ u, pw: '' })}>Reset password</Button>
                    {u.active ? (
                      <Button small disabled={busy} onClick={() => update(u.id, { active: false }, `${u.name} can no longer sign in to the portal.`)}>Deactivate</Button>
                    ) : (
                      <Button small variant="primary" disabled={busy} onClick={() => update(u.id, { active: true }, `${u.name} can sign in again.`)}>Reactivate</Button>
                    )}
                  </span>
                ) : null,
            },
          ]}
        />
      </div>

      <Modal
        open={creating}
        title="New portal login"
        onClose={() => setCreating(false)}
        actions={
          <Button variant="primary" disabled={!!problem || create.isPending} title={problem ?? undefined} onClick={() => create.mutate(undefined, { onSuccess: () => setCreating(false) })}>
            {create.isPending ? 'Creating…' : 'Create login'}
          </Button>
        }
      >
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={half}>
            <Field label="Portal for" id="pl-realm">
              <select id="pl-realm" className="inp" value={f.realm} onChange={(e) => setF({ ...f, realm: e.target.value as Realm, party_id: '' })}>
                <option value="customer">A customer</option>
                <option value="vendor">A vendor</option>
              </select>
            </Field>
          </div>
          <div style={{ flex: '2 1 200px', minWidth: 0 }}>
            <Field label={f.realm === 'customer' ? 'Customer' : 'Vendor'} id="pl-party">
              <Select id="pl-party" value={f.party_id} onChange={(v) => setF({ ...f, party_id: v })} options={parties.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
            </Field>
          </div>
        </div>
        <Field label="Person’s name" id="pl-name"><input id="pl-name" className="inp" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="off" /></Field>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={half}><Field label="Email" id="pl-email"><input id="pl-email" className="inp" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" /></Field></div>
          <div style={half}><Field label="Mobile (for OTP sign-in)" id="pl-mobile"><input id="pl-mobile" className="inp" inputMode="numeric" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) })} autoComplete="off" /></Field></div>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 200px', minWidth: 0 }}><Field label="Password (optional, at least 12 characters)" id="pl-pw"><input id="pl-pw" className="inp" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field></div>
          <div style={half}><Field label="Language" id="pl-locale"><select id="pl-locale" className="inp" value={f.locale} onChange={(e) => setF({ ...f, locale: e.target.value })}>{LOCALES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field></div>
        </div>
        {problem && (f.party_id || f.name || f.email || f.mobile) && <div className="note pa">{problem}</div>}
      </Modal>

      <Modal
        open={!!reset}
        title={reset ? `Reset password of ${reset.u.name}` : 'Reset password'}
        onClose={() => setReset(null)}
        actions={
          <Button variant="primary" disabled={busy || (reset?.pw ?? '').length < 12} onClick={async () => { if (reset && (await update(reset.u.id, { reset_password: reset.pw }, 'Password reset. Share it with them privately.'))) setReset(null); }}>
            Reset password
          </Button>
        }
      >
        <Field label="New password (at least 12 characters)" id="pl-rp">
          <input id="pl-rp" className="inp" type="text" autoComplete="off" value={reset?.pw ?? ''} onChange={(e) => reset && setReset({ ...reset, pw: e.target.value })} />
        </Field>
        <div className="sub">They are signed out everywhere.</div>
      </Modal>
    </Card>
  );
}
