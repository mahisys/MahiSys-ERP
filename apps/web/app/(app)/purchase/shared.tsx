'use client';
/** Types and small layout helpers shared by the purchase and stores document screens. */
import type { ReactNode } from 'react';
import type { DocRow } from '@/lib/types';

export interface PoLine { id: string; item_id: string; item_code?: string | null; item_name?: string | null; qty: string; uom: string; rate_paise: string; gst_percent: string; due_date: string; received_qty: string; billed_qty: number; indent_line_id: string | null }
export interface PoDetail extends DocRow {
  vendor_id: string;
  total_paise: string;
  committed_date: string | null;
  acknowledged_at: string | null;
  payment_terms: string | null;
  source_type: string | null;
  source_id: string | null;
  lines: PoLine[];
  grns: { id: string; doc_no: string; doc_date: string; status: string; vendor_invoice_no: string | null }[];
  bills: { id: string; doc_no: string; doc_date: string; status: string; match_status: string; vendor_invoice_no: string; total_paise: string }[];
}
export interface PoRow extends DocRow { vendor_id: string; total_paise: string; committed_date: string | null }
export interface IndentLine { id: string; item_id: string; item_code?: string | null; item_name?: string | null; qty: string; uom: string; est_rate_paise: string; ordered_qty: string }
export interface IndentDetail extends DocRow { origin: string; required_by: string | null; value_paise: string; lines: IndentLine[]; orders: { id: string; doc_no: string; doc_date: string; status: string; vendor_name?: string | null; total_paise: string }[] }
export interface BillableLine {
  grn_line_id: string; grn_id: string; grn_no: string; grn_date: string; plant_id: string; vendor_invoice_no: string | null;
  po_id: string | null; po_no: string | null; po_line_id: string | null; item_id: string; item_code?: string | null; item_name?: string | null; uom: string;
  heat_no: string | null; qc_status: string; received_qty: number; accepted_qty: number; rejected_qty: number; billed_qty: number;
  grn_rate_paise: string; po_rate_paise: string | null; gst_percent: number | null;
}
export interface GrnLine { id: string; po_line_id: string | null; po_id: string | null; po_no: string | null; item_id: string; item_code?: string | null; item_name?: string | null; ordered_qty: string; received_qty: string; accepted_qty: string; rejected_qty: string; uom: string; rate_paise: string; lot_id: string | null; heat_no: string | null; qc_status: string }
export interface GrnDetail extends DocRow { vendor_id: string; warehouse_id: string; gate_entry_id: string | null; vendor_invoice_no: string | null; lines: GrnLine[] }

/** POs that can still receive goods. */
export const RECEIVABLE_PO = ['approved', 'sent', 'acknowledged', 'partially_received'];

export const paiseToRupees = (p?: string | number | bigint | null) => (p === null || p === undefined || p === '' ? '' : (Number(BigInt(p)) / 100).toFixed(2));
export const n = (v: string | number | null | undefined) => Number(v ?? 0);
export const round4 = (v: number) => Math.round(v * 10000) / 10000;

/** Form fields that sit side by side on a desk and wrap to one per row on a phone. */
export function Fields({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>{children}</div>;
}
export function Cell({ children, w = 140 }: { children: ReactNode; w?: number }) {
  return <div style={{ flex: `1 1 ${w}px`, minWidth: 0 }}>{children}</div>;
}

const QC_LABEL: Record<string, string> = { hold: 'Waiting for inspection', not_required: 'No inspection needed', accepted: 'Accepted', rejected: 'Rejected', partial: 'Part rejected' };
export const qcLabel = (s: string) => QC_LABEL[s] ?? s.replace(/_/g, ' ');
export const qcTone = (s: string): 'g' | 'a' | 'r' | 'n' => (s === 'hold' ? 'a' : s === 'rejected' ? 'r' : s === 'accepted' || s === 'not_required' ? 'g' : 'n');
