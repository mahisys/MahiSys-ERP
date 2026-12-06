import { constants, createCipheriv, createDecipheriv, publicEncrypt, randomBytes } from 'crypto';
import { EwayBillResult, GspAdapter, GspError, GstinStatus, IrnResult, TransportDetails } from './types';

/**
 * Live adapter for the NIC e-invoice API (sandbox or production).
 *
 * Protocol (NIC e-invoice API v1.03/v1.04):
 *  1. Auth: the login JSON is RSA-encrypted with NIC's public key; the response carries an
 *     AuthToken and a session key (SEK) that is AES-256-ECB encrypted with our random app key.
 *  2. Every business call sends {"Data": base64(AES-256-ECB(SEK, json))} and the response
 *     "Data" is decrypted the same way.
 *
 * Credentials come from the environment (see nicFromEnv) and never enter an invoice payload.
 * `fetchImpl` is injectable so the protocol can be tested without network access.
 */
export interface NicConfig {
  baseUrl: string; // e.g. https://einv-apisandbox.nic.in
  clientId: string;
  clientSecret: string;
  userName: string;
  password: string;
  publicKeyPem: string; // NIC public key supplied with the API credentials
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

interface Session {
  gstin: string;
  authToken: string;
  sek: Buffer;
  expiresAt: number;
}

const aesEcb = (key: Buffer, data: Buffer, mode: 'enc' | 'dec'): Buffer => {
  const c = mode === 'enc' ? createCipheriv('aes-256-ecb', key, null) : createDecipheriv('aes-256-ecb', key, null);
  return Buffer.concat([c.update(data), c.final()]);
};

/** NIC dates are dd/mm/yyyy; internal docs use ISO yyyy-mm-dd or already dd/mm/yyyy. */
const nicDate = (d: string): string => (/^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d);
/** NIC returns "yyyy-mm-dd hh:mm:ss" in IST; convert to an ISO instant. */
const nicInstant = (s?: string): string => {
  if (!s) return new Date().toISOString();
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+05:30`).toISOString();
  const n = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2}) ?(AM|PM)?$/i.exec(s);
  if (n) return new Date(`${n[3]}-${n[2]}-${n[1]}T${n[4]}:${n[5]}:${n[6]}+05:30`).toISOString();
  return new Date(s).toISOString();
};

export class NicGspAdapter implements GspAdapter {
  readonly name = 'nic';
  private session: Session | null = null;
  private readonly f: typeof fetch;

  constructor(private readonly cfg: NicConfig) {
    this.f = cfg.fetchImpl ?? fetch;
  }

  private headers(gstin: string, withToken: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
      gstin,
      user_name: this.cfg.userName,
    };
    if (withToken && this.session) h.AuthToken = this.session.authToken;
    return h;
  }

  async authenticate(gstin: string): Promise<void> {
    if (this.session && this.session.gstin === gstin && this.session.expiresAt > Date.now() + 60_000) return;
    const appKey = randomBytes(32);
    const login = JSON.stringify({ UserName: this.cfg.userName, Password: this.cfg.password, AppKey: appKey.toString('base64'), ForceRefreshAccessToken: false });
    const encrypted = publicEncrypt({ key: this.cfg.publicKeyPem, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(login)).toString('base64');
    const res = await this.call('POST', '/eivital/v1.04/auth', gstin, { Data: encrypted }, false);
    const data = res.Data;
    if (!data?.AuthToken || !data?.Sek) throw new GspError('AUTH', 'NIC authentication returned no token', 'unavailable');
    const sek = aesEcb(appKey, Buffer.from(data.Sek, 'base64'), 'dec');
    const expiry = data.TokenExpiry ? new Date(nicInstant(data.TokenExpiry)).getTime() : Date.now() + 5 * 3600_000;
    this.session = { gstin, authToken: data.AuthToken, sek, expiresAt: expiry };
  }

  /** Raw HTTP call. Throws GspError for transport failures and NIC error envelopes. */
  private async call(method: 'GET' | 'POST', path: string, gstin: string, body: unknown, withToken: boolean, timeoutMs = 20_000): Promise<any> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await this.f(this.cfg.baseUrl.replace(/\/$/, '') + path, { method, headers: this.headers(gstin, withToken), body: method === 'POST' ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new GspError('TIMEOUT', 'NIC did not respond in time', 'timeout');
      throw new GspError('UNAVAILABLE', `NIC unreachable: ${(e as Error).message}`, 'unavailable');
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 500) throw new GspError(String(res.status), `NIC server error ${res.status}`, 'unavailable');
    let json: any;
    try {
      json = await res.json();
    } catch {
      throw new GspError('BAD_RESPONSE', 'NIC returned a response that is not JSON', 'unavailable');
    }
    return json;
  }

  /** Encrypted business call: encrypts the body with the SEK, decrypts and unwraps the answer. */
  private async secure(method: 'GET' | 'POST', path: string, gstin: string, body?: unknown, timeoutMs?: number): Promise<any> {
    await this.authenticate(gstin);
    const s = this.session!;
    const payload = body === undefined ? undefined : { Data: aesEcb(s.sek, Buffer.from(JSON.stringify(body)), 'enc').toString('base64') };
    const json = await this.call(method, path, gstin, payload, true, timeoutMs);
    if (json.Status === 1 || json.Status === '1') {
      return json.Data ? JSON.parse(aesEcb(s.sek, Buffer.from(json.Data, 'base64'), 'dec').toString('utf8')) : {};
    }
    const errs: Array<{ ErrorCode: string; ErrorMessage: string }> = json.ErrorDetails ?? [];
    const first = errs[0];
    const code = first?.ErrorCode ?? 'UNKNOWN';
    const message = errs.map((e) => e.ErrorMessage).join('; ') || json.error || 'NIC rejected the request';
    if (code === '2150') {
      const info = Array.isArray(json.InfoDtls) ? json.InfoDtls[0]?.Desc : json.InfoDtls?.Desc;
      const e = new GspError(code, 'Duplicate IRN', 'duplicate');
      (e as any).existing = info;
      throw e;
    }
    if (['1005', '1006', '1007'].includes(code)) this.session = null; // token invalid or expired
    throw new GspError(code, message, 'rejected');
  }

  private toIrn(d: any): IrnResult {
    return { irn: d.Irn, ackNo: String(d.AckNo), ackDt: nicInstant(d.AckDt), signedInvoice: d.SignedInvoice ?? '', signedQr: d.SignedQRCode ?? '', ewbNo: d.EwbNo ? String(d.EwbNo) : undefined, ewbValidTill: d.EwbValidTill ? nicInstant(d.EwbValidTill) : undefined };
  }

  async generateIrn(gstin: string, payload: unknown, opts?: { timeoutMs?: number }): Promise<IrnResult> {
    try {
      return this.toIrn(await this.secure('POST', '/eicore/v1.03/Invoice', gstin, payload, opts?.timeoutMs));
    } catch (e) {
      // NIC says the IRN already exists: fetch it so the caller gets the real result.
      if (e instanceof GspError && e.kind === 'duplicate') {
        const p = payload as any;
        const existing = await this.getIrnByDoc(gstin, p?.DocDtls?.Typ, p?.DocDtls?.No, p?.DocDtls?.Dt);
        if (existing) return existing;
      }
      throw e;
    }
  }

  async cancelIrn(gstin: string, irn: string, reasonCode: string, remark: string) {
    const d = await this.secure('POST', '/eicore/v1.03/Invoice/Cancel', gstin, { Irn: irn, CnlRsn: reasonCode, CnlRem: remark });
    return { cancelledAt: nicInstant(d.CancelDate) };
  }

  async getIrnByDoc(gstin: string, docType: string, docNo: string, docDate: string): Promise<IrnResult | null> {
    try {
      const q = `?doctype=${encodeURIComponent(docType)}&docnum=${encodeURIComponent(docNo)}&docdate=${encodeURIComponent(nicDate(docDate))}`;
      return this.toIrn(await this.secure('GET', `/eicore/v1.03/Invoice/irnbydocdetails${q}`, gstin));
    } catch (e) {
      if (e instanceof GspError && e.kind === 'rejected') return null; // not found
      throw e;
    }
  }

  private toEwb(d: any, fallbackNo?: string): EwayBillResult {
    return { ewbNo: String(d.EwbNo ?? fallbackNo), ewbDate: nicInstant(d.EwbDt), validUntil: nicInstant(d.EwbValidTill) };
  }

  async generateEwayBill(gstin: string, payload: unknown): Promise<EwayBillResult> {
    return this.toEwb(await this.secure('POST', '/eiewb/v1.03/ewaybill', gstin, payload));
  }

  async generateEwayBillByIrn(gstin: string, irn: string, t: TransportDetails): Promise<EwayBillResult> {
    const body: Record<string, unknown> = { Irn: irn, Distance: Math.round(t.distanceKm), TransMode: t.mode ?? '1', VehType: 'R' };
    if (t.transporterGstin) body.TransId = t.transporterGstin;
    if (t.transporterName) body.TransName = t.transporterName;
    if (t.vehicleNo) body.VehNo = t.vehicleNo.replace(/[\s-]/g, '').toUpperCase();
    return this.toEwb(await this.secure('POST', '/eiewb/v1.03/ewaybill', gstin, body));
  }

  async cancelEwayBill(gstin: string, ewbNo: string, reasonCode: string): Promise<void> {
    await this.secure('POST', '/eiewb/v1.03/ewayapi/cancel', gstin, { ewbNo: Number(ewbNo), cancelRsnCode: Number(reasonCode) || 2, cancelRmrk: 'Cancelled from MahiSys' });
  }

  async extendEwayBill(gstin: string, ewbNo: string, remainingKm: number, reason: string): Promise<EwayBillResult> {
    const d = await this.secure('POST', '/eiewb/v1.03/ewayapi/extend', gstin, { EwbNo: Number(ewbNo), RemainingDistance: Math.round(remainingKm), ExtnRsn: reason, ExtnRemarks: reason });
    return this.toEwb(d, ewbNo);
  }

  async validateGstin(gstin: string): Promise<GstinStatus> {
    try {
      const d = await this.secure('GET', `/eivital/v1.04/Master/gstin/${encodeURIComponent(gstin)}`, this.session?.gstin ?? gstin);
      const status = (d.Status ?? 'ACT') as GstinStatus['status'];
      return { gstin, status, legalName: d.LegalName, stateCode: d.StateCode ? String(d.StateCode).padStart(2, '0') : gstin.slice(0, 2) };
    } catch (e) {
      if (e instanceof GspError && e.kind === 'rejected') return { gstin, status: 'INV' };
      throw e;
    }
  }
}

/** Builds the adapter from environment variables; throws with a plain message if any is missing. */
export function nicFromEnv(env: NodeJS.ProcessEnv = process.env): NicGspAdapter {
  const need = ['NIC_BASE_URL', 'NIC_CLIENT_ID', 'NIC_CLIENT_SECRET', 'NIC_USERNAME', 'NIC_PASSWORD', 'NIC_PUBLIC_KEY_PEM'] as const;
  const missing = need.filter((k) => !env[k]);
  if (missing.length) throw new Error(`GSP_ADAPTER=nic needs these settings: ${missing.join(', ')}`);
  return new NicGspAdapter({
    baseUrl: env.NIC_BASE_URL!,
    clientId: env.NIC_CLIENT_ID!,
    clientSecret: env.NIC_CLIENT_SECRET!,
    userName: env.NIC_USERNAME!,
    password: env.NIC_PASSWORD!,
    publicKeyPem: env.NIC_PUBLIC_KEY_PEM!.replace(/\\n/g, '\n'),
  });
}
