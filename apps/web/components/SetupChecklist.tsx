'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardTitle, Pill } from '@mahisys/ui';
import type { Paged } from '@/lib/api';
import { useApi } from '@/lib/hooks';

const KEY = 'mahisys.setup.dismissed';

interface Step { title: string; why: string; href: string; done: boolean | null }

/**
 * First-day guide for a new company: what to enter, in the order that works, with a tick as each
 * step is done. Hidden once everything that can be checked is done, or when dismissed.
 */
export function SetupChecklist() {
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try { setHidden(localStorage.getItem(KEY) === '1'); } catch { setHidden(false); }
  }, []);
  const useCount = (path: string) => useApi<Paged<unknown>>(path, { pageSize: 1 }, { staleTime: 30_000, retry: false });
  const customers = useCount('/masters/customer');
  const vendors = useCount('/masters/vendor');
  const items = useCount('/masters/item');
  const wcs = useCount('/masters/work_centre');
  const machines = useCount('/masters/machine');
  const banks = useApi<unknown[]>('/accounts/banks', undefined, { staleTime: 30_000, retry: false });
  const stock = useApi<unknown[]>('/stores/stock', undefined, { staleTime: 30_000, retry: false });
  const users = useApi<unknown[]>('/admin/users/all', undefined, { staleTime: 30_000, retry: false });

  const some = (q: { data?: Paged<unknown>; isError: boolean }) => (q.isError ? null : q.data ? q.data.total > 0 : false);
  const steps: Step[] = [
    { title: 'Add your customers', why: 'Name, GSTIN, credit days and limit.', href: '/masters', done: some(customers) },
    { title: 'Add your vendors', why: 'Steel, castings, job workers: anyone you buy from.', href: '/masters', done: some(vendors) },
    { title: 'Add your items', why: 'Raw materials, bought-out parts and the products you make (HSN and GST rate on each).', href: '/masters', done: some(items) },
    { title: 'Add work centres and machines', why: 'Needed for routings, scheduling and costing.', href: '/masters', done: some(wcs) && some(machines) },
    { title: 'Give each product a BOM and routing', why: 'Open the item in Engineering: this is what makes costing, material planning and work orders work.', href: '/engineering', done: null },
    { title: 'Load opening stock', why: 'Import what is on the shelf today, with lot or heat numbers.', href: '/masters', done: stock.isError ? null : stock.data ? stock.data.length > 0 : false },
    { title: 'Add your bank account', why: 'Needed to record customer receipts and vendor payments.', href: '/accounts', done: banks.isError ? null : banks.data ? banks.data.length > 0 : false },
    { title: 'Add your team', why: 'Give sales, stores, production and accounts their own logins so tasks reach the right person.', href: '/admin/users', done: users.isError ? null : users.data ? users.data.length > 1 : false },
  ];
  const checkable = steps.filter((s) => s.done !== null);
  const loading = [customers, vendors, items, wcs, machines, banks, stock, users].some((q) => q.isLoading);
  if (hidden || loading || checkable.every((s) => s.done)) return null;
  const doneCount = checkable.filter((s) => s.done).length;
  const firstOpen = steps.findIndex((s) => s.done === false);
  return (
    <Card>
      <CardTitle action={<button className="btn" onClick={() => { try { localStorage.setItem(KEY, '1'); } catch { /* private window */ } setHidden(true); }}>Hide</button>}>
        Get started · {doneCount} of {checkable.length} done · <Link href="/help">How to use</Link>
      </CardTitle>
      {steps.map((s, i) => (
        <div className="li" key={s.title} style={{ alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', gap: 10 }}>
            <Pill tone={s.done ? 'g' : i === firstOpen ? 'a' : 'n'}>{s.done ? 'Done' : i === firstOpen ? 'Next' : s.done === null ? 'Then' : 'To do'}</Pill>
            <div>
              <b>{s.title}</b>
              <small style={{ display: 'block' }}>{s.why}</small>
            </div>
          </div>
          {!s.done && <Link className="btn" href={s.href}>Open</Link>}
        </div>
      ))}
    </Card>
  );
}
