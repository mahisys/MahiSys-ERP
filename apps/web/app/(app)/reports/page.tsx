'use client';
import { Card, CardTitle, EmptyState, ListItem, PageHeader, Row, Table, formatMoney, formatQty, useToast } from '@mahisys/ui';
import { downloadCsv } from '@/lib/api';
import { istToday, useApi } from '@/lib/hooks';

const REPORTS: { title: string; sub: string; path: string; sort: string; file: string }[] = [
  { title: 'Sales order register', sub: 'All orders with value, promised date and status', path: '/sales/orders', sort: '-doc_date', file: 'sales-orders' },
  { title: 'Quotation register', sub: 'Quotes with revision and status', path: '/sales/quotations', sort: '-doc_date', file: 'quotations' },
  { title: 'Purchase order register', sub: 'POs with vendor, value and status', path: '/purchase/orders', sort: '-doc_date', file: 'purchase-orders' },
  { title: 'Vendor bills and match status', sub: 'Three-way match result and due dates', path: '/purchase/bills', sort: 'due_date', file: 'vendor-bills' },
  { title: 'GRN register', sub: 'Goods received by vendor and date', path: '/stores/grns', sort: '-doc_date', file: 'grns' },
  { title: 'Work order register', sub: 'Planned vs good quantity and status', path: '/production/work-orders', sort: '-doc_date', file: 'work-orders' },
  { title: 'Job-work challans', sub: 'Material at vendors (ITC-04 working)', path: '/jobwork/challans', sort: 'doc_date', file: 'jobwork-challans' },
  { title: 'NCR register', sub: 'Rejections with cost and disposition', path: '/quality/ncrs', sort: '-doc_date', file: 'ncrs' },
  { title: 'Invoice register', sub: 'Sales invoices with IRN status', path: '/dispatch/invoices', sort: '-doc_date', file: 'invoices' },
  { title: 'Item master', sub: 'Items with type, HSN and lead time', path: '/masters/item', sort: 'code', file: 'items' },
];

interface Hsn { hsn: string; qty: number; taxable_paise: string; cgst_paise: string; sgst_paise: string; igst_paise: string }

export default function ReportsPage() {
  const toast = useToast();
  const today = istToday();
  const gst = useApi<{ hsn_summary: Hsn[] }>('/finance/gst/outward', { from: `${today.slice(0, 8)}01`, to: today });
  return (
    <>
      <PageHeader title="Reports" sub="Standard registers export to Excel (CSV); GST working is prepared from the invoices" />
      <Row style={{ flex: 1 }}>
        <Card flex={2}>
          <CardTitle>Registers</CardTitle>
          {REPORTS.map((r) => (
            <ListItem key={r.path} title={r.title} subtitle={r.sub} right={<button className="link" onClick={() => downloadCsv(r.path, { sort: r.sort }, r.file).catch((e: Error) => toast(e.message, 'bad'))}>Export to Excel</button>} />
          ))}
        </Card>
        <Card flex={3}>
          <CardTitle>HSN summary · this month (outward)</CardTitle>
          <Table rowKey={(h) => h.hsn} rows={gst.data?.hsn_summary ?? []} empty={<EmptyState title={gst.isLoading ? 'Loading…' : 'No invoices this month'} />} columns={[
            { key: 'h', header: 'HSN', render: (h) => <b>{h.hsn}</b> },
            { key: 'q', header: 'Qty', num: true, render: (h) => formatQty(h.qty) },
            { key: 't', header: 'Taxable ₹', num: true, render: (h) => formatMoney(h.taxable_paise, { plain: true }) },
            { key: 'c', header: 'CGST ₹', num: true, render: (h) => formatMoney(h.cgst_paise, { plain: true }) },
            { key: 's', header: 'SGST ₹', num: true, render: (h) => formatMoney(h.sgst_paise, { plain: true }) },
            { key: 'i', header: 'IGST ₹', num: true, render: (h) => formatMoney(h.igst_paise, { plain: true }) },
          ]} />
        </Card>
      </Row>
    </>
  );
}
