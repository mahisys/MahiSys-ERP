'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, CardTitle, FieldBox, PageHeader, Pill, Row, useToast } from '@mahisys/ui';
import { Field } from '@/components/Field';
import { QrCode } from '@/components/QrCode';
import { post } from '@/lib/api';
import { normaliseCode } from '@/lib/loginFlow';
import { useMe } from '@/lib/hooks';

const ADMIN_ROLES = ['system_admin', 'owner'];

interface Setup { secret: string; otpauth_url: string }

/** Group a base32 secret in fours so it is easy to type into an authenticator app. */
const groupSecret = (s: string) => s.replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim();

function PasswordCard() {
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const problem = !f.current ? 'Enter your current password.' : f.next.length < 12 ? 'Use at least 12 characters.' : f.next === f.current ? 'Choose a password different from the current one.' : f.next !== f.confirm ? 'The two new passwords do not match.' : null;
  return (
    <Card flex={1}>
      <CardTitle>Change password</CardTitle>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (problem) return;
          setBusy(true);
          try {
            await post('/auth/password', { current_password: f.current, new_password: f.next });
            setF({ current: '', next: '', confirm: '' });
            toast('Password changed. Other devices are signed out.', 'ok');
          } catch (ex) {
            toast((ex as Error).message, 'bad');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Current password" id="pw-cur"><input id="pw-cur" className="inp" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password (at least 12 characters)" id="pw-new"><input id="pw-new" className="inp" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
        <Field label="New password again" id="pw-conf"><input id="pw-conf" className="inp" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        {problem && (f.next || f.confirm) && <div className="err" style={{ marginBottom: 10 }}>{problem}</div>}
        <Button type="submit" variant="primary" disabled={!!problem || busy}>{busy ? 'Saving…' : 'Change password'}</Button>
      </form>
    </Card>
  );
}

function TwoFactorCard({ enabled, admin }: { enabled: boolean; admin: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const refreshMe = () => qc.invalidateQueries({ queryKey: ['/auth/me'] });

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      toast((e as Error).message, 'bad');
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes!.join('\n'));
      toast('Recovery codes copied.', 'ok');
    } catch {
      toast('Could not copy. Select the codes and copy them by hand.', 'bad');
    }
  };

  return (
    <Card flex={1}>
      <CardTitle action={codes ? undefined : enabled ? <Pill tone="g">On</Pill> : <Pill tone={admin ? 'a' : 'n'}>Off</Pill>}>Two-factor authentication</CardTitle>
      {codes ? (
        <>
          <div className="note pg" style={{ marginBottom: 12 }}>
            <b>Two-factor authentication is on.</b> Save these recovery codes somewhere safe. Each one works once if you lose your phone. They will not be shown again.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8, marginBottom: 14 }} aria-label="Recovery codes">
            {codes.map((c) => (
              <code key={c} className="fld" style={{ margin: 0, fontSize: 14, fontWeight: 600, letterSpacing: 1, textAlign: 'center' }}>{c}</code>
            ))}
          </div>
          <div className="btns">
            <Button onClick={copy}>Copy codes</Button>
            <Button variant="primary" onClick={() => setCodes(null)}>I have saved them</Button>
          </div>
        </>
      ) : enabled ? (
        <>
          <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>Signing in asks for a code from your authenticator app after your password.</div>
          {disabling ? (
            <>
              <Field label="6-digit code from your authenticator app, or a recovery code if you lost your phone" id="tf-off"><input id="tf-off" className="inp" autoComplete="one-time-code" value={code} onChange={(e) => setCode(normaliseCode(e.target.value, /[a-z]/i.test(e.target.value)))} style={{ fontSize: 20, letterSpacing: 4, minHeight: 44 }} /></Field>
              <div className="btns">
                <Button onClick={() => { setDisabling(false); setCode(''); }}>Keep it on</Button>
                <Button variant="primary" disabled={busy || !(/^\d{6}$/.test(code) || code.replace(/-/g, '').length >= 10)} onClick={async () => { const r = await run(async () => { await post('/auth/totp/disable', { code }); return true; }); if (r) { toast('Two-factor authentication is off.', 'ok'); setDisabling(false); setCode(''); refreshMe(); } }}>Turn off</Button>
              </div>
            </>
          ) : (
            <Button onClick={() => setDisabling(true)}>Turn off two-factor</Button>
          )}
          {admin && <div className="note pa" style={{ marginTop: 12 }}>Admin accounts should keep two-factor on.</div>}
        </>
      ) : setup ? (
        <>
          <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>1. Scan this code with Google Authenticator, Microsoft Authenticator or a similar app. 2. Enter the 6-digit code it shows.</div>
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: 12 }}>
            <QrCode value={setup.otpauth_url} size={168} label="QR code to add MahiSys to your authenticator app" />
            <div style={{ flex: '1 1 180px', minWidth: 0 }}>
              <FieldBox label="Can't scan? Enter this key">
                <span style={{ wordBreak: 'break-all', letterSpacing: 1 }}>{groupSecret(setup.secret)}</span>
              </FieldBox>
              <Field label="6-digit code" id="tf-code">
                <input id="tf-code" className="inp" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(normaliseCode(e.target.value, false))} style={{ fontSize: 20, letterSpacing: 6, minHeight: 44 }} />
              </Field>
            </div>
          </div>
          <div className="btns">
            <Button onClick={() => { setSetup(null); setCode(''); }}>Cancel</Button>
            <Button
              variant="primary"
              disabled={busy || code.length !== 6}
              onClick={async () => {
                const r = await run(() => post<{ ok: boolean; recovery_codes: string[] }>('/auth/totp/enable', { code }));
                if (r) {
                  setCodes(r.recovery_codes ?? []);
                  setSetup(null);
                  setCode('');
                  refreshMe();
                }
              }}
            >
              Turn on
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="sub" style={{ marginTop: 0, marginBottom: 12 }}>Protect your account with a code from an authenticator app on your phone, asked after your password.</div>
          {admin && <div className="note pa" style={{ marginBottom: 12 }}>You have admin rights. Turn on two-factor authentication.</div>}
          <Button variant="primary" disabled={busy} onClick={async () => { const r = await run(() => post<Setup>('/auth/totp/setup', {})); if (r) setSetup(r); }}>
            Set up two-factor
          </Button>
        </>
      )}
    </Card>
  );
}

export default function AccountPage() {
  const me = useMe();
  const m = me.data;
  const admin = !!m?.roles.some((r) => ADMIN_ROLES.includes(r.role));
  const plant = (id: string | null) => (id ? m?.plants?.find((p) => p.id === id)?.name ?? 'Plant' : 'All plants');
  return (
    <>
      <PageHeader title="My account" sub={m ? `${m.name} · ${m.company?.name ?? ''}` : 'Loading…'} />
      <Row>
        <Card flex={1}>
          <CardTitle>Profile</CardTitle>
          <FieldBox label="Name">{m?.name ?? '—'}</FieldBox>
          <FieldBox label="Company">{m?.company?.name ?? '—'}</FieldBox>
          <div className="lbl">Roles</div>
          {m?.roles.map((r, i) => (
            <div key={i} className="li">
              <span style={{ textTransform: 'capitalize' }}>{r.role.replace(/_/g, ' ')}</span>
              <b>{plant(r.plantId)}</b>
            </div>
          ))}
        </Card>
        <PasswordCard />
        <TwoFactorCard enabled={!!m?.totp_enabled} admin={admin} />
      </Row>
    </>
  );
}

