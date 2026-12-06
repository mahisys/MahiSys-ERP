'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQueries } from '@tanstack/react-query';
import { Card, CardTitle, EmptyState, ListItem, PageHeader, StatusPill, formatDate } from '@mahisys/ui';
import { api, type Paged } from '@/lib/api';

interface Hit { id: string; doc_no?: string; code?: string; name?: string; doc_date?: string; status?: string }
const SOURCES: { label: string; path: string; href: (h: Hit) => string }[] = [
  { label: 'Sales orders', path: '/sales/orders', href: (h) => `/sales/orders/${h.id}` },
  { label: 'Quotations', path: '/sales/quotations', href: (h) => `/sales/quotations/${h.id}` },
  { label: 'Work orders', path: '/production/work-orders', href: (h) => `/costing?wo=${h.id}` },
  { label: 'Purchase orders', path: '/purchase/orders', href: () => '/purchase' },
  { label: 'Invoices', path: '/dispatch/invoices', href: (h) => `/einvoice/${h.id}` },
  { label: 'Job-work challans', path: '/jobwork/challans', href: (h) => `/jobwork?challan=${h.id}` },
  { label: 'Items', path: '/masters/item', href: (h) => `/engineering/items/${h.id}` },
  { label: 'Vendors', path: '/masters/vendor', href: () => '/purchase' },
  { label: 'Customers', path: '/masters/customer', href: () => '/sales' },
];

/** Global search across the main registers (each list's own `q` search). */
export default function SearchPage() {
  const q = useSearchParams().get('q') ?? '';
  const res = useQueries({ queries: SOURCES.map((s) => ({ queryKey: [s.path, 'search', q], queryFn: () => api<Paged<Hit>>(s.path, { query: { q, pageSize: 5, sort: s.path.startsWith('/masters') ? 'code' : 'doc_no' } }), enabled: q.length > 0 })) });
  const any = res.some((r) => (r.data?.data.length ?? 0) > 0);
  return (
    <>
      <PageHeader title={`Search · “${q}”`} sub="Orders, items, work orders, vendors and documents" />
      {!any && <Card><EmptyState title={res.some((r) => r.isLoading) ? 'Searching…' : 'Nothing found'}>Try a document number like SO-2284 or an item code.</EmptyState></Card>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 16 }}>
        {SOURCES.map((s, i) => {
          const rows = res[i].data?.data ?? [];
          if (!rows.length) return null;
          return (
            <Card key={s.path}>
              <CardTitle action={String(res[i].data?.total ?? 0)}>{s.label}</CardTitle>
              {rows.map((h) => (
                <Link key={h.id} href={s.href(h)}>
                  <ListItem title={h.doc_no ?? `${h.code} · ${h.name}`} subtitle={h.doc_date ? formatDate(h.doc_date) : undefined} right={h.status ? <StatusPill status={h.status} /> : undefined} />
                </Link>
              ))}
            </Card>
          );
        })}
      </div>
    </>
  );
}
