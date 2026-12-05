'use client';
import { Suspense, useReducer, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@mahisys/ui';
import { login, requestOtp, verifyOtp, verifyTotp } from '@/lib/api';
import { codeComplete, loginReducer, normaliseCode } from '@/lib/loginFlow';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'password' | 'otp'>(params.get('otp') ? 'otp' : 'password');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [flow, dispatch] = useReducer(loginReducer, { step: 'credentials' });
  const [totp, setTotp] = useState('');
  const twoFactor = flow.step === 'totp' ? flow : null;

  const go = (fallback: string) => {
    const next = params.get('next');
    router.replace(next && next.startsWith('/') && !next.startsWith('/login') ? next : fallback);
  };

  async function otpSubmit() {
    setBusy(true);
    setErr(null);
    try {
      if (!sent) {
        await requestOtp(mobile.replace(/\D/g, ''));
        setSent(true);
      } else {
        await verifyOtp(mobile.replace(/\D/g, ''), code);
        go('/operator');
      }
    } catch (ex) {
      setErr((ex as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form
        className="card"
        style={{ width: 'min(400px, 100%)', padding: '28px 26px' }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (mode === 'otp') return otpSubmit();
          setBusy(true);
          setErr(null);
          try {
            if (twoFactor) {
              await verifyTotp(twoFactor.challenge, totp);
              dispatch({ type: 'verified' });
              go('/');
              return;
            }
            const r = await login(id.trim(), pw);
            dispatch({ type: 'result', result: r });
            if ('token' in r) go('/');
            else setPw('');
          } catch (ex) {
            setErr((ex as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="logo" style={{ padding: '0 0 22px' }}>
          <div className="lm">M</div>
          <div>
            <div className="ln" style={{ color: '#0B1D66' }}>MahiSys</div>
            <div className="ls" style={{ color: '#1800AD' }}>ERP</div>
          </div>
        </div>
        <h1 style={{ fontSize: 22 }}>Sign in</h1>
        <div className="sub" style={{ marginBottom: 14 }}>
          {twoFactor ? (twoFactor.recovery ? 'Enter one of the recovery codes you saved when you turned on two-factor authentication.' : 'Open your authenticator app and enter the 6-digit code for MahiSys.') : mode === 'password' ? 'Use your work email or mobile number.' : 'Shop floor: get a one-time code on your registered mobile.'}
        </div>
        {!twoFactor && (
          <div className="seg" role="group" aria-label="Sign-in method" style={{ marginBottom: 16 }}>
            <button type="button" className={mode === 'password' ? 'on' : undefined} onClick={() => { setMode('password'); setErr(null); }}>Password</button>
            <button type="button" className={mode === 'otp' ? 'on' : undefined} onClick={() => { setMode('otp'); setErr(null); }}>Login with OTP</button>
          </div>
        )}
        {twoFactor ? (
          <>
            <label className="lbl" htmlFor="totp">{twoFactor.recovery ? 'Recovery code' : 'Authenticator code'}</label>
            <input
              id="totp"
              className="inp"
              autoFocus
              inputMode={twoFactor.recovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              value={totp}
              onChange={(e) => setTotp(normaliseCode(e.target.value, twoFactor.recovery))}
              required
              style={{ marginBottom: 8, minHeight: 44, fontSize: 20, letterSpacing: twoFactor.recovery ? 2 : 6 }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
              <button type="button" className="link" onClick={() => { dispatch({ type: 'toggle_recovery' }); setTotp(''); setErr(null); }}>
                {twoFactor.recovery ? 'Use the authenticator code' : 'Use a recovery code'}
              </button>
              <button type="button" className="link" onClick={() => { dispatch({ type: 'back' }); setTotp(''); setErr(null); }}>
                Back
              </button>
            </div>
          </>
        ) : mode === 'password' ? (
          <>
            <label className="lbl" htmlFor="login">Email or mobile</label>
            <input id="login" className="inp" autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} required style={{ marginBottom: 12 }} />
            <label className="lbl" htmlFor="pw">Password</label>
            <input id="pw" className="inp" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required style={{ marginBottom: 16 }} />
          </>
        ) : (
          <>
            <label className="lbl" htmlFor="mobile">Mobile number</label>
            <input id="mobile" className="inp" type="tel" inputMode="numeric" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} required disabled={sent} style={{ marginBottom: 12, minHeight: 44 }} />
            {sent && (
              <>
                <label className="lbl" htmlFor="code">6-digit code sent by SMS / WhatsApp</label>
                <input id="code" className="inp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required style={{ marginBottom: 8, minHeight: 44, fontSize: 20, letterSpacing: 6 }} />
                <button type="button" className="link" style={{ marginBottom: 14, display: 'block' }} onClick={() => { setSent(false); setCode(''); }}>Use a different number</button>
              </>
            )}
          </>
        )}
        {err && <div className="note pr" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        <Button type="submit" variant="primary" disabled={busy || (twoFactor ? !codeComplete(totp, twoFactor.recovery) : mode === 'otp' && (mobile.replace(/\D/g, '').length < 10 || (sent && code.length !== 6)))} style={{ width: '100%', minHeight: 44 }}>
          {busy ? 'Please wait…' : twoFactor ? 'Verify and sign in' : mode === 'otp' ? (sent ? 'Verify and sign in' : 'Send code') : 'Sign in'}
        </Button>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
