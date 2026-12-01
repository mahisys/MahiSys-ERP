import { createHash } from 'crypto';
import { EwayBillResult, GspAdapter, GspError, GstinStatus, IrnResult, TransportDetails } from './types';

/**
 * Deterministic fake GSP for development and tests (SPEC §10.1).
 * IRN = sha256(sellerGstin|docType|docNo|fy) like the real IRN, so the same document always
 * maps to the same IRN. Behaviour can be scripted per document number for tests.
 */
export class MockGspAdapter implements GspAdapter {
  readonly name = 'mock';
  private readonly issued = new Map<string, IrnResult>();
  private readonly cancelled = new Set<string>();
  /** docNo -> behaviour for the next generateIrn call(s). */
  readonly script = new Map<string, Array<'timeout' | 'ok' | { reject: { code: string; message: string; field?: string } }>>();
  /** GSTINs that the mock reports as cancelled/invalid. */
  readonly inactiveGstins = new Set<string>();
  calls: Array<{ op: string; args: unknown[] }> = [];
  private ackCounter = 112600000000;
  private ewbCounter = 331000000000;

  constructor(private readonly now: () => Date = () => new Date()) {}

  async authenticate(): Promise<void> {
    this.calls.push({ op: 'authenticate', args: [] });
  }

  private key(gstin: string, docType: string, docNo: string, docDate: string) {
    return `${gstin}|${docType}|${docNo}|${docDate.slice(-4)}`;
  }

  async generateIrn(gstin: string, payload: any): Promise<IrnResult> {
    this.calls.push({ op: 'generateIrn', args: [gstin, payload?.DocDtls?.No] });
    const docNo: string = payload?.DocDtls?.No;
    const docType: string = payload?.DocDtls?.Typ;
    const docDate: string = payload?.DocDtls?.Dt;
    const buyer: string = payload?.BuyerDtls?.Gstin;
    const steps = this.script.get(docNo);
    const step = steps && steps.length ? steps.shift() : 'ok';
    if (step === 'timeout') {
      // The real GSP may have processed the request even though we timed out:
      // register the IRN so a later getIrnByDoc finds it (duplicate-protection scenario).
      this.issue(gstin, docType, docNo, docDate);
      throw new GspError('TIMEOUT', 'GSP did not respond in time', 'timeout');
    }
    if (step && typeof step === 'object') {
      throw new GspError(step.reject.code, step.reject.message, 'rejected', step.reject.field);
    }
    if (buyer && this.inactiveGstins.has(buyer)) {
      throw new GspError('3074', `Buyer GSTIN ${buyer} is cancelled or inactive`, 'rejected', 'BuyerDtls.Gstin');
    }
    const k = this.key(gstin, docType, docNo, docDate);
    if (this.issued.has(k)) {
      throw new GspError('2150', 'Duplicate IRN', 'duplicate');
    }
    return this.issue(gstin, docType, docNo, docDate);
  }

  private issue(gstin: string, docType: string, docNo: string, docDate: string): IrnResult {
    const k = this.key(gstin, docType, docNo, docDate);
    const existing = this.issued.get(k);
    if (existing) return existing;
    const irn = createHash('sha256').update(k).digest('hex');
    const ackNo = String(++this.ackCounter);
    const ackDt = this.now().toISOString();
    const signedQr = Buffer.from(JSON.stringify({ SellerGstin: gstin, DocNo: docNo, DocTyp: docType, DocDt: docDate, Irn: irn, IrnDt: ackDt })).toString('base64');
    const r: IrnResult = { irn, ackNo, ackDt, signedInvoice: `mock-signed.${irn.slice(0, 16)}`, signedQr };
    this.issued.set(k, r);
    return r;
  }

  async cancelIrn(gstin: string, irn: string, reasonCode: string, remark: string) {
    this.calls.push({ op: 'cancelIrn', args: [gstin, irn, reasonCode, remark] });
    this.cancelled.add(irn);
    return { cancelledAt: this.now().toISOString() };
  }

  async getIrnByDoc(gstin: string, docType: string, docNo: string, docDate: string) {
    this.calls.push({ op: 'getIrnByDoc', args: [gstin, docType, docNo, docDate] });
    return this.issued.get(this.key(gstin, docType, docNo, docDate)) ?? null;
  }

  private ewb(distanceKm: number): EwayBillResult {
    const now = this.now();
    const days = Math.max(1, Math.ceil(distanceKm / 200));
    const until = new Date(now.getTime() + days * 86400000);
    return { ewbNo: String(++this.ewbCounter), ewbDate: now.toISOString(), validUntil: until.toISOString() };
  }

  async generateEwayBill(gstin: string, payload: any) {
    this.calls.push({ op: 'generateEwayBill', args: [gstin] });
    return this.ewb(Number(payload?.distanceKm ?? 100));
  }

  async generateEwayBillByIrn(gstin: string, irn: string, t: TransportDetails) {
    this.calls.push({ op: 'generateEwayBillByIrn', args: [gstin, irn] });
    return this.ewb(t.distanceKm);
  }

  async cancelEwayBill(gstin: string, ewbNo: string) {
    this.calls.push({ op: 'cancelEwayBill', args: [gstin, ewbNo] });
  }

  async extendEwayBill(gstin: string, ewbNo: string, remainingKm: number) {
    this.calls.push({ op: 'extendEwayBill', args: [gstin, ewbNo] });
    return { ...this.ewb(remainingKm), ewbNo };
  }

  async validateGstin(gstin: string): Promise<GstinStatus> {
    this.calls.push({ op: 'validateGstin', args: [gstin] });
    if (this.inactiveGstins.has(gstin)) return { gstin, status: 'CNL' };
    return { gstin, status: 'ACT', stateCode: gstin.slice(0, 2) };
  }
}
