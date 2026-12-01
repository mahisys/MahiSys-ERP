import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'MahiSys · Operator', manifest: '/manifest.webmanifest', appleWebApp: { capable: true, title: 'MahiSys', statusBarStyle: 'default' } };

export default function OperatorLayout({ children }: { children: React.ReactNode }) {
  return children;
}
