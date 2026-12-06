import { MessagingAdapter } from './types';
import { MockMessagingAdapter } from './mock';
import { MetaWhatsAppAdapter, Msg91SmsAdapter, SmtpEmailAdapter } from './providers';

/**
 * Messaging adapters from configuration:
 *   WHATSAPP_ADAPTER=meta  WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TOKEN, WHATSAPP_ALERT_TEMPLATE, [WHATSAPP_ACTION_TEMPLATE, WHATSAPP_LANGUAGE]
 *   SMS_ADAPTER=msg91      MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID, [MSG91_ALERT_TEMPLATE_ID]
 *   EMAIL_ADAPTER=smtp     SMTP_URL (smtps://user:pass@host:465), EMAIL_FROM
 * Anything not configured stays on the mock (messages recorded in notification_log, not sent).
 */
export function messagingFromEnv(env: NodeJS.ProcessEnv): Record<string, MessagingAdapter> {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is required for the configured messaging adapter`);
    return v;
  };
  const whatsapp = env.WHATSAPP_ADAPTER === 'meta'
    ? new MetaWhatsAppAdapter({ phoneNumberId: need('WHATSAPP_PHONE_NUMBER_ID'), token: need('WHATSAPP_TOKEN'), alertTemplate: need('WHATSAPP_ALERT_TEMPLATE'), actionTemplate: env.WHATSAPP_ACTION_TEMPLATE || undefined, language: env.WHATSAPP_LANGUAGE || 'en' })
    : new MockMessagingAdapter('whatsapp');
  const sms = env.SMS_ADAPTER === 'msg91'
    ? new Msg91SmsAdapter({ authKey: need('MSG91_AUTH_KEY'), otpTemplateId: need('MSG91_OTP_TEMPLATE_ID'), alertTemplateId: env.MSG91_ALERT_TEMPLATE_ID || undefined })
    : new MockMessagingAdapter('sms');
  const email = env.EMAIL_ADAPTER === 'smtp' ? new SmtpEmailAdapter(need('SMTP_URL'), need('EMAIL_FROM')) : new MockMessagingAdapter('email');
  return { whatsapp, sms, email, push: new MockMessagingAdapter('push') };
}

/** Which channels still use the mock (for the production start-up check). */
export function mockChannels(env: NodeJS.ProcessEnv): string[] {
  return [env.WHATSAPP_ADAPTER === 'meta' ? null : 'whatsapp', env.SMS_ADAPTER === 'msg91' ? null : 'sms', env.EMAIL_ADAPTER === 'smtp' ? null : 'email'].filter(Boolean) as string[];
}
