import { MessagingAdapter, OutboundMessage, SendResult } from './types';

/** Records messages in memory; used in dev and tests until a provider is chosen. */
export class MockMessagingAdapter implements MessagingAdapter {
  readonly sent: OutboundMessage[] = [];
  private n = 0;
  constructor(public readonly channel: 'whatsapp' | 'email' | 'sms' | 'push') {}
  async send(msg: OutboundMessage): Promise<SendResult> {
    this.sent.push(msg);
    return { providerRef: `${this.channel}-mock-${++this.n}` };
  }
}
