/** Real messaging adapters (request shapes, webhook parsing), OTP over SMS, Meta webhook, standard cost, GSTR-1 JSON. */
import { createHmac } from 'crypto';
import request from 'supertest';
import { MetaWhatsAppAdapter, Msg91SmsAdapter, messagingFromEnv, mockChannels, toE164Digits } from '@mahisys/integrations';
import { MESSAGING_ADAPTERS } from '../src/modules/platform/notification.service';
import { Ctx, ok, setup, teardown, today } from './helpers';

describe('messaging providers', () => {
  const realFetch = global.fetch;
  let calls: Array<{ url: string; init: any }> = [];
  const respond = (status: number, body: any) => {
    global.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status });
    }) as any;
  };
  beforeEach(() => { calls = []; });
  afterAll(() => { global.fetch = realFetch; });

  it('normalises Indian mobiles', () => {
    expect(toE164Digits('98765 43210')).toBe('919876543210');
    expect(toE164Digits('+91-9876543210')).toBe('919876543210');
    expect(toE164Digits('09876543210')).toBe('919876543210');
  });

  it('sends a WhatsApp template, with quick-reply payloads when an action template is set', async () => {
    respond(200, { messages: [{ id: 'wamid.1' }] });
    const wa = new MetaWhatsAppAdapter({ phoneNumberId: '111', token: 'tkn', alertTemplate: 'erp_alert', actionTemplate: 'erp_action', language: 'en' });
    const r = await wa.send({ to: '9876543210', template: 'task', params: { title: 'Inspect GRN-12', level: 2 }, buttons: [{ id: 'done:abc', label: 'Done' }] } as any);
    expect(r.providerRef).toBe('wamid.1');
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/111/messages');
    expect(calls[0].init.headers.authorization).toBe('Bearer tkn');
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({ messaging_product: 'whatsapp', to: '919876543210', type: 'template', template: { name: 'erp_action', language: { code: 'en' } } });
    expect(body.template.components[0].parameters[0].text).toContain('Inspect GRN-12');
    expect(body.template.components[1]).toEqual({ type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'done:abc' }] });
  });

  it('surfaces provider errors', async () => {
    respond(401, { error: { message: 'Invalid OAuth access token' } });
    const wa = new MetaWhatsAppAdapter({ phoneNumberId: '111', token: 'bad', alertTemplate: 'erp_alert' });
    await expect(wa.send({ to: '9876543210', template: 'task', params: {} } as any)).rejects.toThrow(/401 Invalid OAuth/);
  });

  it('sends OTP through the MSG91 flow template and refuses alerts with no template', async () => {
    respond(200, { type: 'success', request_id: 'req-9' });
    const sms = new Msg91SmsAdapter({ authKey: 'k', otpTemplateId: 'tpl-otp' });
    expect((await sms.send({ to: '9000000012', template: 'otp', params: { code: '123456' } } as any)).providerRef).toBe('req-9');
    expect(calls[0].init.headers.authkey).toBe('k');
    expect(JSON.parse(calls[0].init.body)).toEqual({ template_id: 'tpl-otp', short_url: '0', recipients: [{ mobiles: '919000000012', otp: '123456' }] });
    await expect(sms.send({ to: '9000000012', template: 'task', params: {} } as any)).rejects.toThrow(/No MSG91 template/);
  });

  it('verifies Meta signatures and parses text, button and interactive replies', () => {
    const raw = Buffer.from('{"a":1}');
    const sig = `sha256=${createHmac('sha256', 'shh').update(raw).digest('hex')}`;
    expect(MetaWhatsAppAdapter.verifySignature(raw, sig, 'shh')).toBe(true);
    expect(MetaWhatsAppAdapter.verifySignature(raw, sig, 'other')).toBe(false);
    expect(MetaWhatsAppAdapter.verifySignature(raw, undefined, 'shh')).toBe(false);
    const msgs = MetaWhatsAppAdapter.parseWebhook({ entry: [{ changes: [{ value: { messages: [
      { from: '919876543210', type: 'text', text: { body: 'where is SO-2284' } },
      { from: '919876543210', type: 'button', button: { payload: 'done:t1', text: 'Done' } },
      { from: '919876543210', type: 'interactive', interactive: { button_reply: { id: 'snooze:t1' } } },
    ] } }] }] });
    expect(msgs).toEqual([
      { from: '9876543210', text: 'where is SO-2284' },
      { from: '9876543210', buttonId: 'done:t1', text: 'Done' },
      { from: '9876543210', buttonId: 'snooze:t1' },
    ]);
  });

  it('picks adapters from configuration and requires their settings', () => {
    expect(mockChannels({} as any)).toEqual(['whatsapp', 'sms', 'email']);
    const a = messagingFromEnv({ WHATSAPP_ADAPTER: 'meta', WHATSAPP_PHONE_NUMBER_ID: '1', WHATSAPP_TOKEN: 't', WHATSAPP_ALERT_TEMPLATE: 'x', SMS_ADAPTER: 'msg91', MSG91_AUTH_KEY: 'k', MSG91_OTP_TEMPLATE_ID: 'o' } as any);
    expect(a.whatsapp).toBeInstanceOf(MetaWhatsAppAdapter);
    expect(a.sms).toBeInstanceOf(Msg91SmsAdapter);
    expect(() => messagingFromEnv({ SMS_ADAPTER: 'msg91' } as any)).toThrow(/MSG91_AUTH_KEY/);
  });
});

describe('OTP, Meta webhook, standard cost and GSTR-1 JSON (API)', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });
  afterAll(async () => teardown(c));

  it('sends the sign-in OTP by SMS', async () => {
    const sms = c.app.get(MESSAGING_ADAPTERS).sms;
    ok(await request(c.app.getHttpServer()).post('/auth/otp/request').send({ mobile: '9000000012' }));
    const m = sms.sent.at(-1);
    expect(m).toMatchObject({ to: '9000000012', template: 'otp' });
    expect(m.params.code).toMatch(/^\d{6}$/);
  });

  it('answers the Meta verification handshake and rejects unsigned inbound posts', async () => {
    process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me';
    process.env.WHATSAPP_APP_SECRET = 'app-secret';
    const st = request(c.app.getHttpServer());
    const ok1 = await st.get('/webhooks/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-me', 'hub.challenge': '42' });
    expect(ok1.status).toBe(200);
    expect(ok1.text).toBe('42');
    expect((await st.get('/webhooks/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' })).status).toBe(403);
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '919000000012', type: 'text', text: { body: 'hi' } }] } }] }] });
    expect((await st.post('/webhooks/whatsapp/meta').set('content-type', 'application/json').set('x-hub-signature-256', 'sha256=00').send(payload)).status).toBe(403);
    const sig = `sha256=${createHmac('sha256', 'app-secret').update(payload).digest('hex')}`;
    const good = await st.post('/webhooks/whatsapp/meta').set('content-type', 'application/json').set('x-hub-signature-256', sig).send(payload);
    expect(good.status).toBe(201);
    expect(good.body).toEqual({ ok: true, handled: 1 });
  });

  it('stores standard cost per element on the work order and compares it with actual', async () => {
    const s = c.seed;
    const wo = ok(await c.as('planner').post('/production/work-orders', { plant_id: s.plantId, item_id: s.items['FB-80'], qty: 20 }));
    const row = await c.prisma.work_order.findUniqueOrThrow({ where: { id: wo.id } });
    const std = row.standard_breakdown as Record<string, string>;
    expect(BigInt(std.material)).toBeGreaterThan(0n);
    expect(BigInt(std.total)).toBe(['material', 'machine', 'labour', 'jobwork', 'overhead'].reduce((a, k) => a + BigInt(std[k]), 0n));
    const jc = ok(await c.as('accountant').get(`/finance/job-cost/${wo.id}`));
    expect(jc.elements.map((e: any) => e.element)).toEqual(['material', 'machine', 'labour', 'jobwork', 'overhead']);
    expect(jc.elements[0]).toMatchObject({ standard_paise: std.material, actual_paise: '0', variance_paise: `-${std.material}` });
  });

  it('exports GSTR-1 JSON for a month and validates the period', async () => {
    expect((await c.as('accountant').get('/gst/gstr1/json?period=2026-13')).status).toBe(422);
    const r = ok(await c.as('accountant').get(`/gst/gstr1/json?period=${today.slice(0, 7)}`));
    expect(r.json.fp).toBe('122026');
    expect(r.json.gstin).toMatch(/^27/);
    expect(r.file_name).toBe(`GSTR1_${r.json.gstin}_202612.json`);
    expect(r.needs_verification).toBe(true);
  });
});
