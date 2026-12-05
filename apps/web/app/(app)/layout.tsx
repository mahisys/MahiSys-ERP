'use client';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AppShell, Modal, Button } from '@mahisys/ui';
import { getSessionUser, getToken, logout, setUnauthorisedHandler } from '@/lib/api';
import { useApi, useMe } from '@/lib/hooks';
import { COMPANY_NAME, PLANT_NAME } from '@/lib/config';

interface HomeTasks { overdue: unknown[]; dueToday: unknown[]; awaitingApproval: unknown[] }

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  const [account, setAccount] = useState(false);

  useEffect(() => {
    setUnauthorisedHandler(() => router.replace(`/login?next=${encodeURIComponent(window.location.pathname)}`));
    if (!getToken()) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else setReady(true);
    return () => setUnauthorisedHandler(null);
  }, [router, pathname]);

  const me = useMe();
  const home = useApi<HomeTasks>(ready ? '/home' : null, undefined, { refetchInterval: 60_000 });
  const alerts = !!home.data && home.data.overdue.length + home.data.dueToday.length + home.data.awaitingApproval.length > 0;
  const name = me.data?.name ?? getSessionUser()?.name;

  if (!ready) return null;
  return (
    <AppShell
      pathname={pathname}
      company={me.data?.company?.name ?? (COMPANY_NAME || undefined)}
      plant={(me.data?.plants?.find((p) => p.id === (me.data?.roles.find((r) => r.plantId)?.plantId ?? me.data?.plants?.[0]?.id))?.name ?? PLANT_NAME) || undefined}
      userName={name}
      hasAlerts={alerts}
      onBell={() => router.push('/#tasks')}
      onAvatar={() => setAccount(true)}
      onSearch={(q) => router.push(`/search?q=${encodeURIComponent(q)}`)}
      renderLink={({ href, className, children: c, onClick, ...rest }) => (
        <Link href={href} className={className} onClick={onClick} aria-current={rest['aria-current']}>
          {c}
        </Link>
      )}
    >
      <Suspense fallback={null}>{children}</Suspense>
      <Modal
        open={account}
        title={name ?? 'Account'}
        onClose={() => setAccount(false)}
        actions={
          <>
            <Button onClick={() => { setAccount(false); router.push('/account'); }}>My account</Button>
            <Button onClick={() => router.push('/operator')}>Operator screen</Button>
            <Button
              variant="primary"
              onClick={async () => {
                await logout().catch(() => undefined);
                router.replace('/login');
              }}
            >
              Sign out
            </Button>
          </>
        }
      >
        <div className="sub" style={{ marginTop: 0 }}>
          Roles: {me.data?.roles.map((r) => r.role.replace(/_/g, ' ')).join(', ') || '—'}
        </div>
        {me.data?.roles.some((r) => r.role === 'system_admin' || r.role === 'owner') && !me.data.totp_enabled && (
          <div className="note pa" style={{ marginTop: 10 }}>
            Two-factor authentication is off. Turn it on in My account.
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
