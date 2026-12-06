'use client';
import { useParams } from 'next/navigation';
import { EinvoiceView } from '@/components/EinvoiceView';

export default function EinvoicePage() {
  const { id } = useParams<{ id: string }>();
  return <EinvoiceView id={id} />;
}
