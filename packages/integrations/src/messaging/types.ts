/** Outbound/inbound messaging adapters (SPEC §6.3, §12). */
export interface OutboundMessage {
  to: string;
  template: string;
  params: Record<string, string>;
  buttons?: Array<{ id: string; title: string }>;
  attachments?: Array<{ name: string; url: string }>;
}

export interface SendResult {
  providerRef: string;
}

export interface MessagingAdapter {
  readonly channel: 'whatsapp' | 'email' | 'sms' | 'push';
  send(msg: OutboundMessage): Promise<SendResult>;
}

/** Normalised inbound WhatsApp event (button tap or free text). */
export interface InboundMessage {
  from: string;
  text?: string;
  buttonId?: string; // e.g. "task:<id>:approve"
  contextRef?: string;
}
