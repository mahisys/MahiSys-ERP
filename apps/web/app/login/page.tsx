'use client';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@mahisys/ui';
import { login } from '@/lib/api';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="center">
      <form
        className="card"
        style={{ width: 'min(400px, 100%)', padding: '28px 26px' }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            await login(id.trim(), pw);
            const next = params.get('next');
            router.replace(next && next.startsWith('/') && !next.startsWith('/login') ? next : '/');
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
        <div className="sub" style={{ marginBottom: 18 }}>Use your work email or mobile number.</div>
        <label className="lbl" htmlFor="login">Email or mobile</label>
        <input id="login" className="inp" autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} required style={{ marginBottom: 12 }} />
        <label className="lbl" htmlFor="pw">Password</label>
        <input id="pw" className="inp" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required style={{ marginBottom: 16 }} />
        {err && <div className="note pr" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        <Button type="submit" variant="primary" disabled={busy} style={{ width: '100%', minHeight: 44 }}>
          {busy ? 'Signing in…' : 'Sign in'}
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
