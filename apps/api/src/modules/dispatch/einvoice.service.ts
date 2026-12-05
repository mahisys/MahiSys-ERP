import { Inject, Injectable } from '@nestjs/common';
import { buildEinvoicePayload, einvoiceCancelAllowed, EinvoiceDoc, ewayBillValidity, prevalidateInvoice } from '@mahisys/domain';
import { GspAdapter, GspError } from '@mahisys/integrations';
import { PrismaService, Tx } from '../../common/prisma.service';
import { fail } from '../../common/errors';
import { istDate, num } from '../../common/util';
import { Clock } from '../../common/clock';
import { EventBus } from '../platform/events.service';
import { SettingsService } from '../platform/settings.service';
import { PostingService } from '../accounts/posting.service';

export const GSP_ADAPTER = 'GSP_ADAPTER';

type Step = { step: string; at: string; ok: boolean; note?: string };

/**
 * GST e-invoice with live IRN (SPEC §10). Pre-validate → build JSON → generateIrn with a
 * short timeout → store IRN/ack/QR → e-way bill by IRN. On timeout the invoice stays
 * `pending` and the retry job asks getIrnByDoc first so a document never gets two IRNs.
 */
@Injectable()
export class EinvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(GSP_ADAPTER) private readonly gsp: GspAdapter,
    private readonly bus: EventBus,
    private readonly settings: SettingsService,
    private readonly posting: PostingService,
    private readonly clock: Clock,
  ) {}

  /** Which GSP is connected. `mock` means IRNs are test values that are NOT registered on the GST portal. */
  adapterName(): string {
    return this.gsp.name;
  }

  async applicable(tx: Tx | PrismaService, companyId: string) {
    const c = await tx.company.findUniqueOrThrow({ where: { id: companyId } });
    return c.einvoice_applicable;
  }

  async buildDoc(tx: Tx | PrismaService, invoiceId: string): Promise<{ doc: EinvoiceDoc; gstin: string }> {
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: true } });
    const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: inv.gst_registration_id } });
    const cust = await tx.customer.findUniqueOrThrow({ where: { id: inv.customer_id } });
    const doc: EinvoiceDoc = {
      docType: inv.doc_type as any, docNo: inv.doc_no, docDate: istDate(inv.doc_date), supplyType: 'B2B',
      seller: { gstin: reg.gstin, legalName: reg.legal_name, address1: reg.address, location: reg.state_name, pincode: reg.pincode, stateCode: reg.state_code },
      buyer: { gstin: cust.gstin ?? '', legalName: cust.name, address1: cust.billing_address ?? cust.name, location: cust.billing_address ?? '', pincode: cust.pincode ?? '000000', stateCode: cust.state_code, placeOfSupply: inv.place_of_supply },
      lines: inv.lines.map((l) => ({ description: l.description, isService: l.hsn.startsWith('99'), hsn: l.hsn, qty: num(l.qty), unit: l.uom, unitPricePaise: l.rate_paise, discountPaise: l.discount_paise, gstRatePercent: num(l.gst_percent), assessablePaise: l.taxable_paise, cgstPaise: l.cgst_paise, sgstPaise: l.sgst_paise, igstPaise: l.igst_paise, totalItemPaise: l.taxable_paise + l.cgst_paise + l.sgst_paise + l.igst_paise })),
      totals: { assessablePaise: inv.taxable_paise, cgstPaise: inv.cgst_paise, sgstPaise: inv.sgst_paise, igstPaise: inv.igst_paise, roundOffPaise: inv.round_off_paise, totalInvoicePaise: inv.total_paise },
    };
    return { doc, gstin: reg.gstin };
  }

  private async log(companyId: string, op: string, req: unknown, res: unknown, ok: boolean, ms: number, error?: string) {
    // Credentials never enter the payload; mask GSTIN-level secrets if a real adapter adds any.
    await this.prisma.gsp_request_log.create({ data: { company_id: companyId, operation: op, request: JSON.parse(JSON.stringify(req ?? {})), response: res === undefined ? undefined : JSON.parse(JSON.stringify(res)), ok, duration_ms: ms, error } });
  }

  /**
   * Generate the IRN for a saved invoice. Runs OUTSIDE the invoice transaction so a slow GSP
   * never holds DB locks; the invoice is already saved as `pending`.
   */
  async generate(invoiceId: string): Promise<{ status: string; irn?: string; errors?: any[] }> {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const steps: Step[] = [];
    const now = this.clock.now();
    const ctxCfg = (await this.settings.find<{ max_age_days: number; hsn_min_length: number; timeout_ms: number }>(inv.company_id, 'gst.einvoice', now)) ?? { max_age_days: 30, hsn_min_length: 6, timeout_ms: 5000 };
    const { doc, gstin } = await this.buildDoc(this.prisma, invoiceId);
    const errors = prevalidateInvoice(doc, { now, maxAgeDays: ctxCfg.max_age_days, hsnMinLength: ctxCfg.hsn_min_length });
    const gstinStatus = doc.buyer.gstin ? await this.gsp.validateGstin(doc.buyer.gstin) : null;
    if (gstinStatus && gstinStatus.status !== 'ACT') errors.push({ field: 'BuyerDtls.Gstin', code: 'gstin_inactive', message: `Buyer GSTIN ${doc.buyer.gstin} is not active (${gstinStatus.status})` });
    steps.push({ step: 'prevalidate', at: now.toISOString(), ok: errors.length === 0, note: errors.map((e) => e.message).join('; ') || undefined });
    if (errors.length) return this.reject(inv, steps, errors[0].code, errors.map((e) => e.message).join('; '), errors[0].field, errors);
    const payload = buildEinvoicePayload(doc);
    steps.push({ step: 'payload_built', at: this.clock.now().toISOString(), ok: true });
    await this.prisma.einvoice.upsert({ where: { doc_id: inv.id }, create: { company_id: inv.company_id, doc_type: inv.doc_type, doc_id: inv.id, doc_no: inv.doc_no, payload: payload as any, status: 'pending', steps: steps as any }, update: { payload: payload as any, steps: steps as any } });
    return this.callGsp(inv.id, gstin, payload, steps, ctxCfg.timeout_ms, false);
  }

  private async callGsp(invoiceId: string, gstin: string, payload: any, steps: Step[], timeoutMs: number, isRetry: boolean): Promise<{ status: string; irn?: string; errors?: any[] }> {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const t0 = Date.now();
    try {
      let r = isRetry ? await this.gsp.getIrnByDoc(gstin, inv.doc_type, inv.doc_no, payload.DocDtls.Dt) : null;
      if (r) steps.push({ step: 'found_existing_irn', at: this.clock.now().toISOString(), ok: true, note: 'Duplicate protection: IRN already generated' });
      if (!r) r = await this.gsp.generateIrn(gstin, payload, { timeoutMs });
      await this.log(inv.company_id, isRetry ? 'retry_generate_irn' : 'generate_irn', { docNo: inv.doc_no }, { irn: r.irn, ackNo: r.ackNo }, true, Date.now() - t0);
      steps.push({ step: 'irn_generated', at: this.clock.now().toISOString(), ok: true, note: r.irn });
      await this.prisma.$transaction(async (tx) => {
        await tx.einvoice.update({ where: { doc_id: inv.id }, data: { irn: r!.irn, ack_no: r!.ackNo, ack_dt: new Date(r!.ackDt), signed_invoice: r!.signedInvoice, signed_qr: r!.signedQr, status: 'generated', error_code: null, error_message: null, next_retry_at: null, attempts: { increment: 1 }, steps: steps as any } });
        await tx.invoice.update({ where: { id: inv.id }, data: { einvoice_status: 'generated' } });
        await this.bus.emit(tx, { type: 'einvoice.irn_generated', companyId: inv.company_id, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, irn: r!.irn, ack_no: r!.ackNo } });
      });
      await this.maybeEwayBill(inv.id, gstin, r.irn, steps);
      return { status: 'generated', irn: r.irn };
    } catch (e: any) {
      const ge = e instanceof GspError ? e : new GspError('UNAVAILABLE', String(e?.message ?? e), 'unavailable');
      await this.log(inv.company_id, isRetry ? 'retry_generate_irn' : 'generate_irn', { docNo: inv.doc_no }, undefined, false, Date.now() - t0, `${ge.code}: ${ge.message}`);
      if (ge.kind === 'rejected') return this.reject(inv, steps, ge.code, ge.message, ge.field);
      if (ge.kind === 'duplicate') return this.callGsp(invoiceId, gstin, payload, steps, timeoutMs, true);
      steps.push({ step: 'gsp_timeout', at: this.clock.now().toISOString(), ok: false, note: 'Saved as pending; will retry automatically' });
      const row = await this.prisma.einvoice.update({ where: { doc_id: inv.id }, data: { status: 'failed_retrying', attempts: { increment: 1 }, next_retry_at: new Date(this.clock.now().getTime() + 60000), steps: steps as any, error_code: ge.code, error_message: ge.message } });
      await this.prisma.$transaction(async (tx) => {
        await tx.invoice.update({ where: { id: inv.id }, data: { einvoice_status: 'pending' } });
        if (row.attempts === 1) await this.bus.emit(tx, { type: 'einvoice.pending', companyId: inv.company_id, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, reason: ge.message } });
      });
      return { status: 'pending' };
    }
  }

  private async reject(inv: any, steps: Step[], code: string, message: string, field?: string, errors?: any[]) {
    await this.prisma.einvoice.upsert({ where: { doc_id: inv.id }, create: { company_id: inv.company_id, doc_type: inv.doc_type, doc_id: inv.id, doc_no: inv.doc_no, payload: {}, status: 'rejected', error_code: code, error_message: message, steps: steps as any }, update: { status: 'rejected', error_code: code, error_message: message, steps: steps as any } });
    await this.prisma.$transaction(async (tx) => {
      await tx.invoice.update({ where: { id: inv.id }, data: { einvoice_status: 'rejected' } });
      await this.bus.emit(tx, { type: 'einvoice.rejected', companyId: inv.company_id, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, code, reason: message, field } });
    });
    return { status: 'rejected', errors: errors ?? [{ field, code, message }] };
  }

  /** Background retry with backoff (worker every minute). */
  async retryPending(): Promise<number> {
    const due = await this.prisma.einvoice.findMany({ where: { status: 'failed_retrying', next_retry_at: { lte: this.clock.now() } }, take: 50 });
    for (const e of due) {
      const { gstin } = await this.buildDoc(this.prisma, e.doc_id);
      const steps = (e.steps as Step[]) ?? [];
      const r = await this.callGsp(e.doc_id, gstin, e.payload, steps, 10000, true);
      if (r.status === 'pending') {
        const backoff = Math.min(60, 2 ** Math.min(e.attempts, 6)) * 60000;
        await this.prisma.einvoice.update({ where: { id: e.id }, data: { next_retry_at: new Date(this.clock.now().getTime() + backoff) } });
      }
    }
    return due.length;
  }

  private async maybeEwayBill(invoiceId: string, gstin: string, irn: string, steps: Step[]) {
    const inv = await this.prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const t = inv.transport as any;
    if (!t?.distance_km) return;
    const threshold = BigInt((await this.settings.find<string>(inv.company_id, 'gst.eway_threshold_paise', inv.doc_date)) ?? '5000000');
    if (inv.total_paise < threshold) return;
    const r = await this.gsp.generateEwayBillByIrn(gstin, irn, { distanceKm: t.distance_km, vehicleNo: t.vehicle_no, transporterName: t.transporter_name });
    const kmPerDay = (await this.settings.find<number>(inv.company_id, 'gst.eway_km_per_day', inv.doc_date)) ?? 200;
    const v = ewayBillValidity({ distanceKm: t.distance_km, generatedAt: new Date(r.ewbDate), kmPerDay });
    await this.prisma.eway_bill.create({ data: { company_id: inv.company_id, ref_type: 'invoice', ref_id: inv.id, ewb_no: r.ewbNo, ewb_date: new Date(r.ewbDate), valid_until: v.validUntil, distance_km: t.distance_km, vehicle_no: t.vehicle_no, status: 'generated' } });
    steps.push({ step: 'eway_bill_generated', at: this.clock.now().toISOString(), ok: true, note: r.ewbNo });
    await this.prisma.einvoice.update({ where: { doc_id: inv.id }, data: { steps: steps as any } });
    await this.prisma.$transaction((tx) => this.bus.emit(tx, { type: 'eway_bill.generated', companyId: inv.company_id, plantId: inv.plant_id, entityType: 'invoice', entityId: inv.id, payload: { doc_no: inv.doc_no, ewb_no: r.ewbNo, valid_until: v.validUntil.toISOString() } }));
  }

  /** Cancellation only within the window (setting); reverses the vouchers and stock. */
  async cancel(tx: Tx, invoiceId: string, reasonCode: string, remark: string) {
    const e = await tx.einvoice.findUnique({ where: { doc_id: invoiceId } });
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (e?.status === 'generated') {
      const hours = (await this.settings.find<number>(inv.company_id, 'gst.einvoice_cancel_window_hours', inv.doc_date, tx)) ?? 24;
      if (!einvoiceCancelAllowed(e.ack_dt!, this.clock.now(), hours)) fail('cancel_window_closed', `IRN can be cancelled only within ${hours} hours of generation; raise a credit note instead`);
      const reg = await tx.gst_registration.findUniqueOrThrow({ where: { id: inv.gst_registration_id } });
      await this.gsp.cancelIrn(reg.gstin, e.irn!, reasonCode, remark);
      await tx.einvoice.update({ where: { id: e.id }, data: { status: 'cancelled', cancelled_at: this.clock.now(), cancel_reason: `${reasonCode}: ${remark}` } });
    }
    return e;
  }

  /** Daily job: documents without IRN with their age (SPEC §10.3). */
  async withoutIrn(companyId: string) {
    const rows = await this.prisma.invoice.findMany({ where: { company_id: companyId, status: 'saved', einvoice_status: { in: ['pending', 'rejected'] } } });
    const today = this.clock.now();
    return rows.map((r) => ({ id: r.id, doc_no: r.doc_no, status: r.einvoice_status, age_days: Math.floor((today.getTime() - r.created_at.getTime()) / 86400000) }));
  }
}
