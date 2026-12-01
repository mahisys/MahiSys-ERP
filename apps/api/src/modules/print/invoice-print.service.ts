import { Injectable } from '@nestjs/common';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const qrcode = require('qrcode-generator');
import { amountInWords, formatDate, groupIndian, paiseToDecimalString } from '@mahisys/domain';
import { PrismaService } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { num } from '../../common/util';
import { renderPrint } from '../platform/customisation.service';
import { PdfService } from './pdf.service';
import { SettingsService } from '../platform/settings.service';

/** Indian grouping with 2 decimals, no symbol: 185024.5 → "1,85,024.50". */
export const money = (p: bigint) => {
  const s = paiseToDecimalString(p < 0n ? -p : p);
  const [i, f] = s.split('.');
  return `${p < 0n ? '-' : ''}${groupIndian(i)}.${(f ?? '00').padEnd(2, '0')}`;
};

const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '96': 'Other country', '97': 'Other territory',
};
export const stateName = (code: string) => `${STATES[code] ?? 'State'} (${code})`;

/** QR as an inline SVG (no external fetch); error level M as on e-invoices. */
export function qrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true });
}

/**
 * Tax invoice / credit note print (SPEC §5 print templates, §10.2 step 5: IRN and QR on the print).
 * Data is gathered here; the layout is the company's default `print_template` for doc_type 'invoice'.
 */
@Injectable()
export class InvoicePrintService {
  constructor(private readonly prisma: PrismaService, private readonly pdf: PdfService, private readonly settings: SettingsService) {}

  async data(invoiceId: string, opts: { copyLabel?: string } = {}) {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
    const [company, reg, cust, e, ewb, so, bank] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: inv.company_id } }),
      this.prisma.gst_registration.findUniqueOrThrow({ where: { id: inv.gst_registration_id } }),
      this.prisma.customer.findUniqueOrThrow({ where: { id: inv.customer_id } }),
      this.prisma.einvoice.findUnique({ where: { doc_id: inv.id } }),
      this.prisma.eway_bill.findFirst({ where: { ref_id: inv.id, status: 'generated' }, orderBy: { created_at: 'desc' } }),
      inv.sales_order_id ? this.prisma.sales_order.findUnique({ where: { id: inv.sales_order_id } }) : Promise.resolve(null),
      this.prisma.bank_account.findFirst({ where: { company_id: inv.company_id } }),
    ]);
    const cpo = so?.customer_po_id ? await this.prisma.customer_po.findUnique({ where: { id: so.customer_po_id } }) : null;
    const original = inv.doc_type === 'CRN' && inv.source_id ? await this.prisma.invoice.findUnique({ where: { id: inv.source_id } }) : null;
    const lots = await this.prisma.lot.findMany({ where: { id: { in: inv.lines.map((l) => l.lot_id!).filter(Boolean) } } });
    const parts = await this.prisma.customer_item_map.findMany({ where: { customer_id: cust.id, item_id: { in: inv.lines.map((l) => l.item_id) } } });
    const intra = inv.igst_paise === 0n && (inv.cgst_paise > 0n || reg.state_code === inv.place_of_supply);
    const hsn = new Map<string, { hsn: string; rate: number; taxable: bigint; cgst: bigint; sgst: bigint; igst: bigint }>();
    for (const l of inv.lines) {
      const k = `${l.hsn}|${num(l.gst_percent)}`;
      const h = hsn.get(k) ?? { hsn: l.hsn, rate: num(l.gst_percent), taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n };
      h.taxable += l.taxable_paise; h.cgst += l.cgst_paise; h.sgst += l.sgst_paise; h.igst += l.igst_paise;
      hsn.set(k, h);
    }
    const t = (inv.transport ?? {}) as Record<string, unknown>;
    const before = inv.taxable_paise + inv.cgst_paise + inv.sgst_paise + inv.igst_paise;
    const jurisdiction = (await this.settings.find<string>(inv.company_id, 'print.jurisdiction', inv.doc_date)) ?? reg.state_name;
    const title = inv.doc_type === 'CRN' ? 'Credit Note' : inv.doc_type === 'DBN' ? 'Debit Note' : 'Tax Invoice';
    const irnOk = e?.status === 'generated' && !!e.irn;
    return {
      title,
      jurisdiction,
      copy_label: opts.copyLabel ?? 'ORIGINAL FOR RECIPIENT',
      doc_no: inv.doc_no,
      doc_date: formatDate(inv.doc_date),
      due_date: inv.doc_type === 'INV' ? formatDate(inv.due_date) : null,
      seller: { legal_name: reg.legal_name, address: reg.address, pincode: reg.pincode, gstin: reg.gstin, state_code: reg.state_code, state_name: reg.state_name, pan: company.pan, cin: company.cin },
      buyer: { name: cust.name, address: cust.billing_address ?? '', pincode: cust.pincode, gstin: cust.gstin ?? 'Unregistered', state_code: cust.state_code },
      ship_to: { name: cust.name, address: cust.shipping_address ?? cust.billing_address ?? '' },
      place_of_supply: stateName(inv.place_of_supply),
      reverse_charge: false,
      against: original ? `${original.doc_no} dated ${formatDate(original.doc_date)}` : null,
      reason: (inv.custom as any)?.reason ?? null,
      so_no: so?.doc_no ?? null,
      customer_po: cpo ? `${cpo.po_no} dated ${formatDate(cpo.po_date)}` : null,
      transport: { vehicle_no: t.vehicle_no ?? null, transporter_name: t.transporter_name ?? null, lr_no: t.lr_no ?? null },
      eway: ewb ? { ewb_no: ewb.ewb_no, valid_until: ewb.valid_until ? formatDate(ewb.valid_until) : '' } : {},
      intra, inter: !intra,
      lines: inv.lines.map((l) => {
        const lot = lots.find((x) => x.id === l.lot_id);
        return {
          description: l.description, hsn: l.hsn, qty: num(l.qty).toLocaleString('en-IN'), uom: l.uom, rate: money(l.rate_paise), taxable: money(l.taxable_paise), gst_rate: num(l.gst_percent),
          cgst: money(l.cgst_paise), sgst: money(l.sgst_paise), igst: money(l.igst_paise), amount: money(l.taxable_paise + l.cgst_paise + l.sgst_paise + l.igst_paise),
          lot_no: lot?.lot_no ?? null, heat_no: lot?.heat_no ?? null, customer_part_no: parts.find((p) => p.item_id === l.item_id)?.customer_part_no ?? null, intra, inter: !intra,
        };
      }),
      hsn_summary: [...hsn.values()].map((h) => ({ hsn: h.hsn, rate: h.rate, taxable: money(h.taxable), cgst: money(h.cgst), sgst: money(h.sgst), igst: money(h.igst), tax: money(h.cgst + h.sgst + h.igst), intra, inter: !intra })),
      totals: {
        taxable: money(inv.taxable_paise), cgst: money(inv.cgst_paise), sgst: money(inv.sgst_paise), igst: money(inv.igst_paise), before_round: money(before),
        round_off: money(inv.round_off_paise), has_round_off: inv.round_off_paise !== 0n, total: money(inv.total_paise), label_span: intra ? 9 : 8,
      },
      total_label: inv.doc_type === 'CRN' ? 'Credit note total' : 'Invoice total',
      total_words: amountInWords(inv.total_paise),
      irn: irnOk ? e!.irn : null,
      ack_no: irnOk ? e!.ack_no : null,
      ack_date: irnOk && e!.ack_dt ? formatDate(e!.ack_dt) : null,
      qr_svg: irnOk && e!.signed_qr ? qrSvg(e!.signed_qr) : null,
      no_irn_note: irnOk ? null : inv.einvoice_status === 'not_applicable' ? null : 'IRN not yet generated — not valid as a tax invoice until it is.',
      bank: bank ? { name: bank.bank_name, account: bank.account_no_masked, ifsc: bank.ifsc } : {},
      declaration: 'We declare that this document shows the actual price of the goods described and that all particulars are true and correct.',
    };
  }

  async html(invoiceId: string, opts: { copyLabel?: string } = {}) {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const tpl = await this.prisma.print_template.findFirst({ where: { company_id: inv.company_id, doc_type: 'invoice', is_default: true } });
    if (!tpl) fail('no_template', 'No default invoice print template is configured');
    return renderPrint(tpl!.html, await this.data(invoiceId, opts));
  }

  async pdfBuffer(invoiceId: string, opts: { copyLabel?: string } = {}) {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    return { pdf: await this.pdf.render(await this.html(invoiceId, opts), { footerLeft: `${inv.doc_no}` }), docNo: inv.doc_no };
  }
}
