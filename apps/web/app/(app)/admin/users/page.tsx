'use client';
import { useMemo, useState } from 'react';
import { Button, Card, CardTitle, EmptyState, FieldBox, KpiCard, Modal, PageHeader, Pill, Row, Table, formatDate, formatTime, useToast, type Column } from '@mahisys/ui';
import { Field, Select } from '@/components/Field';
import { useDebounced } from '@/components/ListCard';
import { api } from '@/lib/api';
import { can, useAction, useApi, useMe } from '@/lib/hooks';
import { newUserProblem, type NewUserForm, type RoleRef } from '@/lib/users';
import { useQueryClient } from '@tanstack/react-query';

interface AdminUser { realm?: string; id: string; name: string; email: string | null; mobile: string | null; locale: string; active: boolean; last_login_at: string | null; totp_enabled: boolean; roles: RoleRef[] }
interface Role { code: string; name: string; head_role?: string | null }

type Show = 'active' | 'inactive' | 'all';
const LOCALES = [{ value: 'en', label: 'English' }, { value: 'mr', label: 'मराठी (Marathi)' }, { value: 'hi', label: 'हिन्दी (Hindi)' }];
const ADMIN_ROLES = ['system_admin', 'owner'];

function RoleRows({ value, onChange, roles, plants }: { value: RoleRef[]; onChange: (v: RoleRef[]) => void; roles: Role[]; plants: { id: string; code: string; name: string }[] }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="lbl">Roles</div>
      {value.map((r, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 180px', minWidth: 0 }}>
            <Select id={`role-${i}`} value={r.role_code} onChange={(v) => onChange(value.map((x, j) => (j === i ? { ...x, role_code: v } : x)))} options={roles.map((x) => ({ value: x.code, label: x.name }))} placeholder="Choose a role…" />
          </div>
          <div style={{ flex: '1 1 140px', minWidth: 0 }}>
            <select className="inp" aria-label={`Plant for role ${i + 1}`} value={r.plant_id ?? ''} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, plant_id: e.target.value || null } : x)))}>
              <option value="">All plants</option>
              {plants.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <Button small disabled={value.length <= 1} onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={`Remove role ${i + 1}`}>
            Remove
          </Button>
        </div>
      ))}
      <button type="button" className="link" style={{ fontSize: 13.5 }} onClick={() => onChange([...value, { role_code: '', plant_id: null }])}>
        + Add another role
      </button>
    </div>
  );
}

const emptyNew: NewUserForm = { name: '', email: '', mobile: '', password: '', locale: 'en', roles: [{ role_code: '', plant_id: null }] };

export default function UsersPage() {
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const users = useApi<AdminUser[]>('/admin/users/all');
  const rolesQ = useApi<Role[]>('/admin/roles', undefined, { staleTime: 10 * 60_000 });
  // Portal roles (customer, vendor) belong to portal logins, not staff users.
  const roles = (rolesQ.data ?? []).filter((r) => !['customer', 'vendor'].includes(r.code));
  const plants = me.data?.plants ?? [];
  const [show, setShow] = useState<Show>('active');
  const [search, setSearch] = useState('');
  const q = useDebounced(search, 150).trim().toLowerCase();
  const [selId, setSelId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(emptyNew);
  const [editRoles, setEditRoles] = useState<RoleRef[] | null>(null);
  const [resetPw, setResetPw] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const roleName = (code: string) => roles.find((r) => r.code === code)?.name ?? code.replace(/_/g, ' ');
  const plantName = (id: string | null) => (id ? plants.find((p) => p.id === id)?.code ?? 'Plant' : 'All plants');
  const all = useMemo(() => (users.data ?? []).filter((u) => !u.realm || u.realm === 'staff'), [users.data]);
  const rows = useMemo(
    () =>
      all
        .filter((u) => (show === 'all' ? true : show === 'active' ? u.active : !u.active))
        .filter((u) => !q || [u.name, u.email, u.mobile, ...u.roles.map((r) => roleName(r.role_code))].some((x) => x?.toLowerCase().includes(q)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [all, show, q, roles],
  );
  const sel = all.find((u) => u.id === selId) ?? rows[0];
  const admins = all.filter((u) => u.active && u.roles.some((r) => ADMIN_ROLES.includes(r.role_code)));
  const admins2fa = admins.filter((u) => u.totp_enabled).length;
  const never = all.filter((u) => u.active && !u.last_login_at).length;

  const create = useAction<void, { id: string }>(() => '/admin/users', {
    body: () => ({ name: form.name.trim(), email: form.email.trim() || undefined, mobile: form.mobile.trim() || undefined, password: form.password || undefined, locale: form.locale, roles: form.roles }),
    invalidate: ['/admin/users'],
    success: 'User created. They can sign in now.',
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

  const canEdit = can(me.data, 'user', 'edit');
  const canCreate = can(me.data, 'user', 'create');
  const problem = newUserProblem(form);

  const cols: Column<AdminUser>[] = [
    { key: 'n', header: 'Name', render: (u) => <b style={{ whiteSpace: 'nowrap' }}>{u.name}</b> },
    { key: 'e', header: 'Email', render: (u) => u.email ?? '—' },
    { key: 'm', header: 'Mobile', render: (u) => u.mobile ?? '—' },
    {
      key: 'r',
      header: 'Roles',
      render: (u) => (
        <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
          {u.roles.map((r, i) => (
            <Pill key={i} tone={ADMIN_ROLES.includes(r.role_code) ? 'b' : 'n'}>{`${roleName(r.role_code)} · ${plantName(r.plant_id)}`}</Pill>
          ))}
        </span>
      ),
    },
    { key: 'a', header: 'Status', render: (u) => (u.active ? <Pill tone="g">Active</Pill> : <Pill tone="n">Deactivated</Pill>) },
    { key: 'l', header: 'Last sign-in', render: (u) => (u.last_login_at ? <span style={{ whiteSpace: 'nowrap' }}>{`${formatDate(u.last_login_at)} ${formatTime(u.last_login_at)}`}</span> : <span className="m">Never</span>) },
    {
      key: 'x',
      header: '',
      render: (u) =>
        canEdit ? (
          <Button
            small
            onClick={(e) => {
              e.stopPropagation();
              setSelId(u.id);
              setEditRoles(u.roles.map((r) => ({ ...r })));
            }}
          >
            Edit roles
          </Button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader
        title="Users and roles"
        sub={`${all.filter((u) => u.active).length} active users · ${roles.length} roles · ${plants.length} plant${plants.length === 1 ? '' : 's'}`}
        actions={
          canCreate ? (
            <Button variant="primary" onClick={() => { setForm(emptyNew); setCreating(true); }}>
              + New user
            </Button>
          ) : undefined
        }
      />
      <Row>
        <KpiCard label="Active users" value={all.filter((u) => u.active).length} tone="b" note={`${all.length} in total`} />
        <KpiCard label="Admins with two-factor" value={`${admins2fa} of ${admins.length}`} tone={admins2fa < admins.length ? 'a' : 'g'} note={admins2fa < admins.length ? 'Ask admins to turn it on in My account' : 'All admins protected'} />
        <KpiCard label="Never signed in" value={never} tone={never ? 'a' : 'g'} note="Active users only" />
        <KpiCard label="Deactivated" value={all.filter((u) => !u.active).length} tone="m" note="Cannot sign in; history kept" />
      </Row>
      <Row style={{ flex: 1 }}>
        <div className="card f3" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="ct" style={{ flexWrap: 'wrap', gap: 10 }}>
            <span>Users</span>
            <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <select className="inp" style={{ width: 150, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as Show)}>
                <option value="active">Active users</option>
                <option value="inactive">Deactivated</option>
                <option value="all">Everyone</option>
              </select>
              <input className="inp" style={{ width: 200, padding: '6px 10px', fontSize: 13, fontFamily: 'Inter' }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, role" aria-label="Search users" />
            </span>
          </div>
          {users.error ? (
            <EmptyState title="Could not load users">{(users.error as Error).message}</EmptyState>
          ) : (
            <Table columns={cols} rows={rows} rowKey={(u) => u.id} onRowClick={(u) => setSelId(u.id)} selectedKey={sel?.id} empty={<EmptyState title={users.isLoading ? 'Loading…' : 'No users match'} />} />
          )}
        </div>
        <Card flex={1} style={{ minWidth: 280 }}>
          {!sel ? (
            <CardTitle>Details</CardTitle>
          ) : (
            <>
              <CardTitle>{sel.name}</CardTitle>
              <FieldBox label="Signs in with">{[sel.email, sel.mobile ? `${sel.mobile} (OTP)` : null].filter(Boolean).join(' · ') || '—'}</FieldBox>
              <FieldBox label="Language">{LOCALES.find((l) => l.value === sel.locale)?.label ?? sel.locale}</FieldBox>
              <FieldBox label="Two-factor authentication">{sel.totp_enabled ? <Pill tone="g">On</Pill> : <Pill tone={sel.roles.some((r) => ADMIN_ROLES.includes(r.role_code)) ? 'a' : 'n'}>Off</Pill>}</FieldBox>
              <FieldBox label="Last sign-in">{sel.last_login_at ? `${formatDate(sel.last_login_at)} ${formatTime(sel.last_login_at)}` : 'Never'}</FieldBox>
              <div className="lbl" style={{ marginTop: 4 }}>Roles</div>
              {sel.roles.map((r, i) => (
                <div key={i} className="li">
                  <span>{roleName(r.role_code)}</span>
                  <b>{plantName(r.plant_id)}</b>
                </div>
              ))}
              {canEdit && (
                <div className="btns" style={{ marginTop: 14, flexWrap: 'wrap' }}>
                  <Button onClick={() => setEditRoles(sel.roles.map((r) => ({ ...r })))}>Edit roles</Button>
                  <Button onClick={() => setResetPw('')}>Reset password</Button>
                  {sel.active ? (
                    <Button disabled={busy || sel.id === me.data?.id} title={sel.id === me.data?.id ? 'You cannot deactivate yourself' : undefined} onClick={() => update(sel.id, { active: false }, `${sel.name} is deactivated and signed out everywhere.`)}>
                      Deactivate
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={busy} onClick={() => update(sel.id, { active: true }, `${sel.name} can sign in again.`)}>
                      Reactivate
                    </Button>
                  )}
                </div>
              )}
              <div className="sub" style={{ marginTop: 12 }}>Changing roles, resetting the password or deactivating signs the user out of every device.</div>
            </>
          )}
        </Card>
      </Row>

      <Modal
        open={creating}
        title="New user"
        onClose={() => setCreating(false)}
        actions={
          <Button variant="primary" disabled={!!problem || create.isPending} title={problem ?? undefined} onClick={() => create.mutate(undefined, { onSuccess: (r) => { setCreating(false); setSelId(r.id); setShow('active'); } })}>
            {create.isPending ? 'Creating…' : 'Create user'}
          </Button>
        }
      >
        <Field label="Name" id="nu-name"><input id="nu-name" className="inp" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" /></Field>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 200px' }}><Field label="Email" id="nu-email"><input id="nu-email" className="inp" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" /></Field></div>
          <div style={{ flex: '1 1 160px' }}><Field label="Mobile (for OTP sign-in)" id="nu-mobile"><input id="nu-mobile" className="inp" inputMode="numeric" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) })} autoComplete="off" /></Field></div>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 200px' }}><Field label="Password (optional, at least 12 characters)" id="nu-pw"><input id="nu-pw" className="inp" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" /></Field></div>
          <div style={{ flex: '1 1 140px' }}><Field label="Language" id="nu-locale"><select id="nu-locale" className="inp" value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })}>{LOCALES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field></div>
        </div>
        <RoleRows value={form.roles} onChange={(v) => setForm({ ...form, roles: v })} roles={roles} plants={plants} />
        {problem && (form.name || form.email || form.mobile) && <div className="note pa">{problem}</div>}
      </Modal>

      <Modal
        open={!!editRoles && !!sel}
        title={sel ? `Roles of ${sel.name}` : 'Roles'}
        onClose={() => setEditRoles(null)}
        actions={
          <Button variant="primary" disabled={busy || !editRoles?.length || editRoles.some((r) => !r.role_code)} onClick={async () => { if (sel && editRoles && (await update(sel.id, { roles: editRoles }, 'Roles saved.'))) setEditRoles(null); }}>
            Save roles
          </Button>
        }
      >
        {editRoles && <RoleRows value={editRoles} onChange={setEditRoles} roles={roles} plants={plants} />}
      </Modal>

      <Modal
        open={resetPw !== null && !!sel}
        title={sel ? `Reset password of ${sel.name}` : 'Reset password'}
        onClose={() => setResetPw(null)}
        actions={
          <Button variant="primary" disabled={busy || (resetPw ?? '').length < 12} onClick={async () => { if (sel && (await update(sel.id, { reset_password: resetPw }, 'Password reset. Share it with the user privately.'))) setResetPw(null); }}>
            Reset password
          </Button>
        }
      >
        <Field label="New password (at least 12 characters)" id="rp-pw">
          <input id="rp-pw" className="inp" type="text" autoComplete="off" value={resetPw ?? ''} onChange={(e) => setResetPw(e.target.value)} />
        </Field>
        <div className="sub">The user is signed out everywhere and should change this password from My account after signing in.</div>
      </Modal>
    </>
  );
}
