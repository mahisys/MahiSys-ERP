'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export interface NavItem {
  label: string;
  href: string;
}

/** Nav order from SPEC §13.2. */
export const MAIN_NAV: NavItem[] = [
  { label: 'Dashboard', href: '/' },
  { label: 'How to use', href: '/help' },
  { label: 'Sales', href: '/sales' },
  { label: 'Engineering', href: '/engineering' },
  { label: 'Masters', href: '/masters' },
  { label: 'Planning', href: '/planning' },
  { label: 'Purchase', href: '/purchase' },
  { label: 'Stores', href: '/stores' },
  { label: 'Production', href: '/production' },
  { label: 'Job Work', href: '/jobwork' },
  { label: 'Quality', href: '/quality' },
  { label: 'Maintenance', href: '/maintenance' },
  { label: 'Dispatch', href: '/dispatch' },
  { label: 'GST e-Invoice', href: '/einvoice' },
  { label: 'Costing', href: '/costing' },
  { label: 'Accounts', href: '/accounts' },
];

export const CUSTOMISE_NAV: NavItem[] = [
  { label: 'Form Builder', href: '/form-builder' },
  { label: 'Workflows', href: '/workflows' },
  { label: 'Reports', href: '/reports' },
  { label: 'Users', href: '/admin/users' },
  { label: 'Settings', href: '/admin/settings' },
];

export type LinkRenderer = (p: { href: string; className: string; children: ReactNode; onClick?: () => void; 'aria-current'?: 'page' }) => ReactNode;

const defaultLink: LinkRenderer = ({ children, ...p }) => <a {...p}>{children}</a>;

/** Which nav item is active for a path: the longest matching prefix ("/" only matches exactly). */
export function activeNav(pathname: string, items: NavItem[] = [...MAIN_NAV, ...CUSTOMISE_NAV]): string | null {
  let best: NavItem | null = null;
  for (const i of items) {
    const match = i.href === '/' ? pathname === '/' : pathname === i.href || pathname.startsWith(`${i.href}/`);
    if (match && (!best || i.href.length > best.href.length)) best = i;
  }
  return best?.href ?? null;
}

export interface AppShellProps {
  pathname: string;
  children: ReactNode;
  company?: string;
  plant?: string;
  userName?: string;
  /** Highlight the bell (red dot) when there is something new. */
  hasAlerts?: boolean;
  onSearch?: (q: string) => void;
  onBell?: () => void;
  onAvatar?: () => void;
  renderLink?: LinkRenderer;
}

export function initials(name?: string): string {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function AppShell({ pathname, children, company, plant, userName, hasAlerts = true, onSearch, onBell, onAvatar, renderLink = defaultLink }: AppShellProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const active = activeNav(pathname);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  useEffect(() => setOpen(false), [pathname]);

  const nav = (items: NavItem[]) =>
    items.map((i) => (
      <React.Fragment key={i.href}>
        {renderLink({
          href: i.href,
          className: `nav${active === i.href ? ' on' : ''}`,
          'aria-current': active === i.href ? 'page' : undefined,
          onClick: () => setOpen(false),
          children: (
            <>
              <i aria-hidden="true" />
              {i.label}
            </>
          ),
        })}
      </React.Fragment>
    ));

  return (
    <div className="shell">
      <div className={`scrim${open ? ' open' : ''}`} onClick={() => setOpen(false)} />
      <nav className={`side${open ? ' open' : ''}`} aria-label="Main">
        <div className="logo">
          <div className="lm">M</div>
          <div>
            <div className="ln">MahiSys</div>
            <div className="ls">ERP</div>
          </div>
        </div>
        {nav(MAIN_NAV)}
        <div className="nl">CUSTOMISE</div>
        {nav(CUSTOMISE_NAV)}
      </nav>
      <div className="main">
        <header className="top">
          <button className="menu" aria-label="Open menu" onClick={() => setOpen(true)}>
            ≡
          </button>
          <form
            className="search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              if (q.trim()) onSearch?.(q.trim());
            }}
          >
            <input
              ref={searchRef}
              style={{ width: '100%', border: 'none', outline: 'none', background: 'transparent', font: 'inherit', color: 'inherit' }}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search orders, items, work orders, vendors… ⌘K"
              aria-label="Search"
            />
          </form>
          <div className="tr">
            {company && (
              <span>
                Company: <b>{company}</b>
                {plant ? ` · ${plant}` : ''}
              </span>
            )}
            <button className="bell" aria-label="Notifications" onClick={onBell} data-alerts={hasAlerts ? 'yes' : 'no'} />
            <button className="av" onClick={onAvatar} aria-label={userName ? `Signed in as ${userName}` : 'Account'} title={userName}>
              {initials(userName)}
            </button>
          </div>
        </header>
        <main className="page">{children}</main>
      </div>
    </div>
  );
}
