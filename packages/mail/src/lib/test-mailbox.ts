import { provide, type Provider } from '@tessellation/core';

import type { OutgoingMessage } from './message.js';
import {
  MAIL_TRANSPORT,
  type MailReceipt,
  type MailTransport,
} from './transport.js';

/**
 * Keeps messages instead of sending them, for tests.
 *
 * ```ts
 * const mailbox = new TestMailbox();
 * const running = await createTestApplication({
 *   ...app,
 *   providers: [...app.providers, provideTestMail(mailbox)],
 * });
 * expect(mailbox.messages[0]?.subject).toBe('Welcome');
 * ```
 */
export class TestMailbox implements MailTransport {
  /** What was sent, oldest first. */
  readonly messages: OutgoingMessage[] = [];

  /** Keeps a message. */
  send(message: OutgoingMessage): Promise<MailReceipt> {
    this.messages.push(message);
    return Promise.resolve({ id: String(this.messages.length), rejected: [] });
  }

  /** The messages sent to an address. */
  to(address: string): OutgoingMessage[] {
    return this.messages.filter(({ to, cc, bcc }) =>
      [...to, ...cc, ...bcc].some((mailbox) => mailbox.address === address),
    );
  }
}

/** Sends every message to `mailbox`. List it after `provideMail()`. */
export function provideTestMail(mailbox: TestMailbox): Provider {
  return provide(MAIL_TRANSPORT, { useValue: mailbox });
}
