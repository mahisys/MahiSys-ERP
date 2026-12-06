import { createDecipheriv, createCipheriv, generateKeyPairSync, privateDecrypt, constants } from 'crypto';
import { GspError, NicGspAdapter, nicFromEnv } from '@mahisys/integrations';

/**
 * A fake NIC server that speaks the real encryption protocol, so the adapter's
 * RSA login, session-key handling and AES request/response bodies are exercised
 * without network access. It is NOT proof the sandbox accepts our payload; that
 * needs real sandbox credentials.
 */
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const SEK = Buffer.alloc(32, 7);
const ecb = (key: Buffer, data: Buffer, enc: boolean) => {
  const c = enc ? createCipheriv('aes-256-ecb', key, null) : createDecipheriv('aes-256-ecb', key, null);
  return Buffer.concat([c.update(data), c.final()]);
};

function fakeNic(handlers: Record<string, (body: any, req: { headers: Record<string, string>; url: string }) => any>) {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  let authCalls = 0;
  const impl = (async (url: string, init: any) => {
    const u = new URL(url);
    const headers = init.headers as Record<string, string>;
    seen.push({ url: u.pathname + u.search, headers });
    const reply = (obj: any) => ({ status: 200, json: async () => obj }) as Response;
    if (u.pathname === '/eivital/v1.04/auth') {
      authCalls++;
      const login = JSON.parse(privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.parse(init.body).Data, 'base64')).toString());
      if (login.Password !== 'secret') return reply({ Status: 0, ErrorDetails: [{ ErrorCode: '1005', ErrorMessage: 'Invalid login' }] });
      const appKey = Buffer.from(login.AppKey, 'base64');
      return reply({ Status: 1, Data: { AuthToken: 'tok-1', Sek: ecb(appKey, SEK, true).toString('base64'), TokenExpiry: '2099-01-01 00:00:00' } });
    }
    const handler = handlers[u.pathname];
    if (!handler) return reply({ Status: 0, ErrorDetails: [{ ErrorCode: '404', ErrorMessage: `no handler ${u.pathname}` }] });
    const body = init.body ? JSON.parse(ecb(SEK, Buffer.from(JSON.parse(init.body).Data, 'base64'), false).toString()) : undefined;
    const out = handler(body, { headers, url: u.pathname + u.search });
    if (out && out.__error) return reply(out.__error);
    return reply({ Status: 1, Data: ecb(SEK, Buffer.from(JSON.stringify(out)), true).toString('base64') });
  }) as unknown as typeof fetch;
  return { impl, seen, authCalls: () => authCalls };
}

const cfg = (fetchImpl: typeof fetch, password = 'secret') => ({ baseUrl: 'https://einv.test', clientId: 'cid', clientSecret: 'csec', userName: 'user', password, publicKeyPem: publicKey, fetchImpl });
const invoice = { DocDtls: { Typ: 'INV', No: 'INV/26-27/01127', Dt: '06/12/2026' } };

describe('NIC e-invoice adapter protocol', () => {
  it('logs in once, sends encrypted bodies with the auth headers, decrypts the IRN', async () => {
    const nic = fakeNic({
      '/eicore/v1.03/Invoice': (body, req) => {
        expect(body.DocDtls.No).toBe('INV/26-27/01127');
        expect(req.headers.AuthToken).toBe('tok-1');
        expect(req.headers.gstin).toBe('27AAAAA0000A1Z5');
        expect(req.headers.client_id).toBe('cid');
        return { AckNo: 112600000001, AckDt: '2026-12-06 21:01:10', Irn: 'a'.repeat(64), SignedInvoice: 'si', SignedQRCode: 'qr' };
      },
    });
    const a = new NicGspAdapter(cfg(nic.impl));
    const r = await a.generateIrn('27AAAAA0000A1Z5', invoice);
    expect(r.irn).toBe('a'.repeat(64));
    expect(r.ackNo).toBe('112600000001');
    expect(r.ackDt).toBe('2026-12-06T15:31:10.000Z'); // 21:01:10 IST
    expect(r.signedQr).toBe('qr');
    await a.generateIrn('27AAAAA0000A1Z5', invoice);
    expect(nic.authCalls()).toBe(1); // session is reused
  });

  it('a rejection becomes a GspError with the NIC code and message', async () => {
    const nic = fakeNic({ '/eicore/v1.03/Invoice': () => ({ __error: { Status: 0, ErrorDetails: [{ ErrorCode: '2172', ErrorMessage: 'Invalid HSN code' }] } }) });
    const a = new NicGspAdapter(cfg(nic.impl));
    await expect(a.generateIrn('27AAAAA0000A1Z5', invoice)).rejects.toMatchObject({ code: '2172', kind: 'rejected', message: 'Invalid HSN code' });
  });

  it('duplicate (2150) returns the IRN NIC already holds instead of failing', async () => {
    const nic = fakeNic({
      '/eicore/v1.03/Invoice': () => ({ __error: { Status: 0, ErrorDetails: [{ ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' }] } }),
      '/eicore/v1.03/Invoice/irnbydocdetails': (_b, req) => {
        expect(req.url).toContain('doctype=INV');
        expect(req.url).toContain('docdate=06%2F12%2F2026');
        return { AckNo: 5, AckDt: '2026-12-06 21:01:10', Irn: 'b'.repeat(64), SignedInvoice: 's', SignedQRCode: 'q' };
      },
    });
    const a = new NicGspAdapter(cfg(nic.impl));
    expect((await a.generateIrn('27AAAAA0000A1Z5', invoice)).irn).toBe('b'.repeat(64));
  });

  it('e-way bill by IRN sends transport details and cleans the vehicle number', async () => {
    let sent: any;
    const nic = fakeNic({ '/eiewb/v1.03/ewaybill': (b) => ((sent = b), { EwbNo: 331000000001, EwbDt: '2026-12-06 21:01:10', EwbValidTill: '2026-12-07 23:59:00' }) });
    const a = new NicGspAdapter(cfg(nic.impl));
    const r = await a.generateEwayBillByIrn('27AAAAA0000A1Z5', 'irn1', { distanceKm: 120, vehicleNo: 'mh12 ab-1234', transporterName: 'Sahyadri Roadlines' });
    expect(sent).toMatchObject({ Irn: 'irn1', Distance: 120, VehNo: 'MH12AB1234', TransName: 'Sahyadri Roadlines', TransMode: '1' });
    expect(r.ewbNo).toBe('331000000001');
  });

  it('wrong password fails with a clear error', async () => {
    const nic = fakeNic({});
    const a = new NicGspAdapter(cfg(nic.impl, 'wrong'));
    await expect(a.authenticate('27AAAAA0000A1Z5')).rejects.toBeInstanceOf(GspError);
  });

  it('network timeout is reported as a timeout, not a rejection', async () => {
    const a = new NicGspAdapter({ ...cfg((async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; }) as unknown as typeof fetch) });
    await expect(a.authenticate('27AAAAA0000A1Z5')).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('settings error names exactly what is missing', () => {
    expect(() => nicFromEnv({ NIC_BASE_URL: 'x' } as any)).toThrow(/NIC_CLIENT_ID.*NIC_PUBLIC_KEY_PEM/);
  });
});
