/** Where a task or document opens in the app. */
export function entityHref(type: string | null | undefined, id: string | null | undefined): string | null {
  if (!type) return null;
  switch (type) {
    case 'sales_order': return id ? `/sales/orders/${id}` : '/sales';
    case 'quotation': return id ? `/sales/quotations/${id}` : '/sales';
    case 'enquiry': return '/sales?tab=enquiries';
    case 'invoice': return id ? `/einvoice/${id}` : '/einvoice';
    case 'debit_note': return id ? `/notes/debit/${id}` : '/notes?tab=debit';
    case 'credit_note': return id ? `/einvoice/${id}` : '/notes';
    case 'item': return id ? `/engineering/items/${id}` : '/engineering';
    case 'ecn': return '/engineering?tab=ecns';
    case 'indent':
    case 'purchase_order':
    case 'vendor_bill': return '/purchase';
    case 'grn':
    case 'gate_entry':
    case 'cycle_count': return '/stores';
    case 'work_order': return id ? `/costing?wo=${id}` : '/production';
    case 'job_card': return '/production';
    case 'jobwork_challan': return id ? `/jobwork?challan=${id}` : '/jobwork';
    case 'ncr':
    case 'inspection_record':
    case 'grn_line': return '/quality';
    case 'breakdown_ticket':
    case 'pm_schedule':
    case 'tool': return '/maintenance';
    case 'mrp_run': return '/planning';
    default: return null;
  }
}

/** Short document-type label for pills ("PO", "QC"). */
export function entityTag(type: string | null | undefined): string {
  const m: Record<string, string> = { purchase_order: 'PO', indent: 'Indent', vendor_bill: 'Bill', ncr: 'QC', inspection_record: 'QC', sales_order: 'SO', quotation: 'Quote', invoice: 'Invoice', breakdown_ticket: 'Breakdown', jobwork_challan: 'Job work', work_order: 'WO', cycle_count: 'Count', ecn: 'ECN', payment: 'Payment' };
  return (type && m[type]) || 'Task';
}
