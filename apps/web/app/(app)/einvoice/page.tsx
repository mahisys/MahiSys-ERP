'use client';
import { EmptyState } from '@mahisys/ui';
import type { Paged } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { EinvoiceView } from '@/components/EinvoiceView';

/** GST e-Invoice home: the most recent invoice, with the register below. */
export default function EinvoiceHome() {
  const latest = useApi<Paged<{ id: string }>>('/dispatch/invoices', { pageSize: 1, sort: '-doc_date' });
  if (latest.isLoading) return <EmptyState title="Loading…" />;
  const id = latest.data?.data[0]?.id;
  if (!id) return <EmptyState title="No invoices yet">Invoices are created from Dispatch; the IRN is generated in the same action.</EmptyState>;
  return <EinvoiceView id={id} />;
}
