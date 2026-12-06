/** GST Suvidha Provider adapter (SPEC §10.1). Real provider is chosen by MahiSys; mock until then. */
export interface IrnResult {
  irn: string;
  ackNo: string;
  ackDt: string; // ISO
  signedInvoice: string;
  signedQr: string;
  ewbNo?: string;
  ewbValidTill?: string;
}

export class GspError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly kind: 'rejected' | 'timeout' | 'unavailable' | 'duplicate',
    public readonly field?: string,
  ) {
    super(message);
  }
}

export interface TransportDetails {
  distanceKm: number;
  transporterGstin?: string;
  transporterName?: string;
  vehicleNo?: string;
  mode?: '1' | '2' | '3' | '4';
}

export interface EwayBillResult {
  ewbNo: string;
  ewbDate: string;
  validUntil: string;
}

export interface GstinStatus {
  gstin: string;
  status: 'ACT' | 'CNL' | 'SUS' | 'INV';
  legalName?: string;
  stateCode?: string;
}

export interface GspAdapter {
  readonly name: string;
  authenticate(gstin: string): Promise<void>;
  generateIrn(gstin: string, payload: unknown, opts?: { timeoutMs?: number }): Promise<IrnResult>;
  cancelIrn(gstin: string, irn: string, reasonCode: string, remark: string): Promise<{ cancelledAt: string }>;
  getIrnByDoc(gstin: string, docType: string, docNo: string, docDate: string): Promise<IrnResult | null>;
  generateEwayBill(gstin: string, payload: unknown): Promise<EwayBillResult>;
  generateEwayBillByIrn(gstin: string, irn: string, transport: TransportDetails): Promise<EwayBillResult>;
  cancelEwayBill(gstin: string, ewbNo: string, reasonCode: string): Promise<void>;
  extendEwayBill(gstin: string, ewbNo: string, remainingKm: number, reason: string): Promise<EwayBillResult>;
  validateGstin(gstin: string): Promise<GstinStatus>;
}
