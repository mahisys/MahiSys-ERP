/**
 * Real messaging providers (SPEC §6.3, §12). Selected by configuration; the mock stays the default.
 * ASSUMPTION: request shapes follow the providers' public APIs as of 2026 (Meta WhatsApp Cloud API
 * v21, MSG91 Flow API v5). Verify against the provider's current documentation when going live.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { InboundMessage, MessagingAdapter, OutboundMessage, SendResult } from './types';

/** Indian 10-digit mobiles get the 91 country code; anything with a country code is kept. */
export function toE164Digits(mobile: string): string {
  const d = mobile.replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return d;
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, timeoutMs = 10000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) throw new Error(`${res.status} ${json?.error?.message ?? json?.message ?? text.slice(0, 200)}`);
    return json;
  } finally {
    clearTimeout(t);
  }
}

/** One-line text for template body variable {{1}}: the alert title plus due / level when present. */
export function messageText(msg: OutboundMessage): string {
  const p = msg.params;
  const parts = [p.title ?? msg.template];
  if (p.level) parts.push(`(escalation level ${p.level})`);
  if (p.due) parts.push(`· due ${new Date(p.due).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`);
  if (p.lines) parts.push(`\n${p.lines}`);
  return parts.join(' ').slice(0, 1000);
}

export interface MetaWhatsAppConfig {
  phoneNumberId: string;
  token: string;
  /** Approved template with one body variable {{1}} — used for every alert. */
  alertTemplate: string;
  /** Optional approved template with body {{1}} and up to 3 quick-reply buttons — used when a task offers actions. */
  actionTemplate?: string;
  language?: string; // e.g. en, en_US, hi, mr
  apiVersion?: string;
}

/** WhatsApp Business via Meta's Cloud API (direct, no BSP). */
export class MetaWhatsAppAdapter implements MessagingAdapter {
  readonly channel = 'whatsapp' as const;
  constructor(private readonly cfg: MetaWhatsAppConfig) {}

  async send(msg: OutboundMessage): Promise<SendResult> {
    const useActions = !!this.cfg.actionTemplate && !!msg.buttons?.length;
    const components: any[] = [{ type: 'body', parameters: [{ type: 'text', text: messageText(msg) }] }];
    if (useActions) {
      msg.buttons!.slice(0, 3).forEach((b, index) => components.push({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload: b.id }] }));
    }
    const body = {
      messaging_product: 'whatsapp',
      to: toE164Digits(msg.to),
      type: 'template',
      template: { name: useActions ? this.cfg.actionTemplate : this.cfg.alertTemplate, language: { code: this.cfg.language ?? 'en' }, components },
    };
    const r = await postJson(`https://graph.facebook.com/${this.cfg.apiVersion ?? 'v21.0'}/${this.cfg.phoneNumberId}/messages`, body, { authorization: `Bearer ${this.cfg.token}` });
    return { providerRef: r?.messages?.[0]?.id ?? 'meta-unknown' };
  }

  /** X-Hub-Signature-256 = sha256=HMAC(app secret, raw body). */
  static verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
    if (!header?.startsWith('sha256=')) return false;
    const want = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
    const a = Buffer.from(header);
    const b = Buffer.from(want);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Normalise a Cloud API webhook payload into inbound messages (text, template button, interactive reply). */
  static parseWebhook(payload: any): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (const entry of payload?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        for (const m of change?.value?.messages ?? []) {
          const from = String(m.from ?? '').replace(/^91(?=\d{10}$)/, '');
          if (m.type === 'text') out.push({ from, text: m.text?.body });
          else if (m.type === 'button') out.push({ from, buttonId: m.button?.payload, text: m.button?.text });
          else if (m.type === 'interactive') out.push({ from, buttonId: m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id });
        }
      }
    }
    return out;
  }
}

export interface Msg91Config {
  authKey: string;
  /** Flow template id for OTP messages (DLT-approved), variable ##otp## */
  otpTemplateId: string;
  /** Flow template id for alerts (DLT-approved), variable ##message## */
  alertTemplateId?: string;
}

/** SMS through MSG91 (DLT-compliant flows; Indian SMS needs pre-registered templates). */
export class Msg91SmsAdapter implements MessagingAdapter {
  readonly channel = 'sms' as const;
  constructor(private readonly cfg: Msg91Config) {}

  async send(msg: OutboundMessage): Promise<SendResult> {
    const isOtp = msg.template === 'otp';
    const templateId = isOtp ? this.cfg.otpTemplateId : this.cfg.alertTemplateId;
    if (!templateId) throw new Error(`No MSG91 template configured for ${msg.template}`);
    const recipient: Record<string, string> = { mobiles: toE164Digits(msg.to) };
    if (isOtp) recipient.otp = msg.params.code;
    else recipient.message = messageText(msg).slice(0, 150);
    const r = await postJson('https://control.msg91.com/api/v5/flow/', { template_id: templateId, short_url: '0', recipients: [recipient] }, { authkey: this.cfg.authKey });
    return { providerRef: r?.request_id ?? r?.message ?? 'msg91' };
  }
}

/** Email over SMTP (any provider: Google Workspace, Amazon SES, Zoho, …). */
export class SmtpEmailAdapter implements MessagingAdapter {
  readonly channel = 'email' as const;
  private transport: Promise<any>;
  constructor(smtpUrl: string, private readonly from: string) {
    this.transport = import('nodemailer').then((nm) => nm.createTransport(smtpUrl));
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const t = await this.transport;
    const subject = msg.params.title ? `MahiSys ERP: ${msg.params.title}`.slice(0, 180) : `MahiSys ERP: ${msg.template.replace(/_/g, ' ')}`;
    const text = [messageText(msg), '', ...(msg.buttons?.length ? ['Open the app to act on this.'] : [])].join('\n');
    const info = await t.sendMail({ from: this.from, to: msg.to, subject, text, attachments: (msg.attachments ?? []).map((a) => ({ filename: a.name, path: a.url })) });
    return { providerRef: info.messageId ?? 'smtp' };
  }
}
