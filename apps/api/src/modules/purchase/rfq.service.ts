import { Injectable } from '@nestjs/common';
import { mulQtyRate } from '@mahisys/domain';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { d, istDate, num, addDays } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { NumberSeriesService } from '../platform/number-series.service';
import { PurchaseService } from './purchase.service';

/**
 * RFQ and quote comparison (SPEC §8.5): rate, lead time, on-time %, quality %, landed cost,
 * and a recommendation that states why.
 * ASSUMPTION: score = 50% landed cost (cheapest = 100) + 20% lead time (fastest = 100)
 * + 15% on-time % + 15% quality % (100 − PPM/10,000). Weights are constants for now.
 */
@Injectable()
export class RfqService {
  constructor(private readonly prisma: PrismaService, private readonly bus: EventBus, private readonly series: NumberSeriesService, private readonly purchase: PurchaseService, private readonly clock: Clock) {}

  async create(tx: Tx, companyId: string, p: { indent_id?: string; deadline: string; vendor_ids: string[]; lines: Array<{ item_id: string; qty: number }> }) {
    if (p.vendor_ids.length < 1) fail('vendors', 'Pick at least one vendor', 'vendor_ids');
    const docNo = await this.series.next(tx, companyId, 'rfq', null, this.clock.now());
    const vendors = await tx.vendor.findMany({ where: { id: { in: p.vendor_ids }, company_id: companyId } });
    if (vendors.length !== p.vendor_ids.length) fail('vendors', 'Unknown vendor in the list', 'vendor_ids');
    const rfq = await tx.rfq.create({ data: { company_id: companyId, doc_no: docNo, doc_date: d(istDate(this.clock.now())), indent_id: p.indent_id, deadline: new Date(`${p.deadline}T17:00:00+05:30`), vendor_ids: p.vendor_ids, lines: p.lines as any, status: 'open' } });
    await this.bus.emit(tx, { type: 'rfq.sent', companyId, entityType: 'rfq', entityId: rfq.id, payload: { doc_no: docNo, deadline: p.deadline, vendors: vendors.length, vendor_names: vendors.map((v) => v.name).join(', ') } });
    return rfq;
  }

  async quote(tx: Tx, rfqId: string, q: { vendor_id: string; item_id: string; rate_paise: bigint; lead_time_days: number; freight_paise?: bigint }) {
    const rfq = await tx.rfq.findUniqueOrThrow({ where: { id: rfqId } });
    if (rfq.status !== 'open') fail('rfq_state', `RFQ ${rfq.doc_no} is ${rfq.status}`);
    if (!rfq.vendor_ids.includes(q.vendor_id)) fail('not_invited', 'This vendor was not invited to the RFQ', 'vendor_id');
    if (!(rfq.lines as any[]).some((l) => l.item_id === q.item_id)) fail('not_in_rfq', 'Item is not on this RFQ', 'item_id');
    await tx.vendor_quote.deleteMany({ where: { rfq_id: rfq.id, vendor_id: q.vendor_id, item_id: q.item_id } });
    return tx.vendor_quote.create({ data: { company_id: rfq.company_id, rfq_id: rfq.id, vendor_id: q.vendor_id, item_id: q.item_id, rate_paise: q.rate_paise, lead_time_days: q.lead_time_days, freight_paise: q.freight_paise ?? 0n, received_at: this.clock.now() } });
  }

  async comparison(rfqId: string) {
    const rfq = await this.prisma.rfq.findUniqueOrThrow({ where: { id: rfqId } });
    const quotes = await this.prisma.vendor_quote.findMany({ where: { rfq_id: rfq.id } });
    const vendors = await this.prisma.vendor.findMany({ where: { id: { in: rfq.vendor_ids } } });
    const items = await this.prisma.item.findMany({ where: { id: { in: (rfq.lines as any[]).map((l) => l.item_id) } } });
    return (rfq.lines as any[]).map((line) => {
      const qs = quotes.filter((q) => q.item_id === line.item_id);
      const rows = qs.map((q) => {
        const v = vendors.find((x) => x.id === q.vendor_id)!;
        const landed = mulQtyRate(Number(line.qty), q.rate_paise) + q.freight_paise;
        return { vendor_id: v.id, vendor: v.name, msme: v.msme_category, rate_paise: q.rate_paise, freight_paise: q.freight_paise, landed_paise: landed, lead_time_days: q.lead_time_days, on_time_percent: v.on_time_percent === null ? null : num(v.on_time_percent), quality_percent: v.quality_ppm === null ? null : Math.max(0, 100 - v.quality_ppm / 10000) };
      });
      const minLanded = rows.reduce((m, r) => (m === null || r.landed_paise < m ? r.landed_paise : m), null as bigint | null);
      const minLead = Math.min(...rows.map((r) => r.lead_time_days));
      const scored = rows.map((r) => {
        const cost = minLanded ? (Number(minLanded) / Number(r.landed_paise)) * 100 : 0;
        const lead = r.lead_time_days ? (minLead / r.lead_time_days) * 100 : 100;
        const score = 0.5 * cost + 0.2 * lead + 0.15 * (r.on_time_percent ?? 100) + 0.15 * (r.quality_percent ?? 100);
        return { ...r, score: Math.round(score * 10) / 10 };
      }).sort((a, b) => b.score - a.score);
      const best = scored[0];
      const cheapest = scored.find((r) => r.landed_paise === minLanded);
      let reason = 'No quotes yet.';
      if (best) {
        const parts = [];
        if (best === cheapest) parts.push('lowest landed cost');
        else if (cheapest) parts.push(`landed cost ${(((Number(best.landed_paise) - Number(cheapest.landed_paise)) / Number(cheapest.landed_paise)) * 100).toFixed(1)}% above ${cheapest.vendor} but better on delivery/quality`);
        if (best.lead_time_days === minLead) parts.push(`fastest lead time (${best.lead_time_days} days)`);
        if (best.on_time_percent !== null) parts.push(`${best.on_time_percent}% on time`);
        if (best.quality_percent !== null) parts.push(`${best.quality_percent.toFixed(1)}% quality`);
        reason = `Recommend ${best.vendor}: ${parts.join(', ')}.`;
      }
      const item = items.find((i) => i.id === line.item_id)!;
      return { item_id: item.id, item_code: item.code, qty: Number(line.qty), quotes: scored, recommended_vendor_id: best?.vendor_id ?? null, reason, missing: rfq.vendor_ids.filter((v) => !qs.some((q) => q.vendor_id === v)).map((id) => vendors.find((x) => x.id === id)!.name) };
    });
  }

  /** Award to one vendor: PO with the quoted rates (approval matrix applies). */
  async award(tx: Tx, rfqId: string, vendorId: string, plantId: string) {
    const rfq = await tx.rfq.findUniqueOrThrow({ where: { id: rfqId } });
    if (rfq.status !== 'open') fail('rfq_state', `RFQ ${rfq.doc_no} is ${rfq.status}`);
    const quotes = await tx.vendor_quote.findMany({ where: { rfq_id: rfq.id, vendor_id: vendorId } });
    if (!quotes.length) fail('no_quote', 'This vendor has not quoted');
    const today = istDate(this.clock.now());
    const indentLines = rfq.indent_id ? await tx.indent_line.findMany({ where: { indent_id: rfq.indent_id } }) : [];
    const po = await this.purchase.createPo(tx, rfq.company_id, {
      plant_id: plantId, vendor_id: vendorId, doc_date: today, source_type: 'rfq', source_id: rfq.id,
      lines: (rfq.lines as any[]).filter((l) => quotes.some((q) => q.item_id === l.item_id)).map((l) => {
        const q = quotes.find((x) => x.item_id === l.item_id)!;
        return { item_id: l.item_id, qty: Number(l.qty), rate_paise: q.rate_paise, due_date: addDays(today, q.lead_time_days), indent_line_id: indentLines.find((il) => il.item_id === l.item_id)?.id };
      }),
    });
    await tx.rfq.update({ where: { id: rfq.id }, data: { status: 'awarded' } });
    await this.bus.emit(tx, { type: 'rfq.awarded', companyId: rfq.company_id, entityType: 'rfq', entityId: rfq.id, payload: { doc_no: rfq.doc_no, po_no: po.doc_no } });
    return po;
  }
}
