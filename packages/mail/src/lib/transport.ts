import { inject, InjectionToken, Logger } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { MailConfig } from './config.js';
import type { OutgoingMessage } from './message.js';
import { SmtpTransport } from './smtp-transport.js';

export interface MailReceipt {
  /** The message's id at the server or service. */
  readonly id: string;
  /** Recipients the server refused, when it took others. */
  readonly rejected: readonly string[];
}

/** Hands messages to a server or a service. */
export interface MailTransport {
  /** Throws a `MailError` when the message was not taken. */
  send: (message: OutgoingMessage) => Promise<MailReceipt>;
}

/**
 * What sends the messages. Defaults to `mail.transport`; provide your own for
 * a service with an HTTP API.
 *
 * ```ts
 * provide(MAIL_TRANSPORT, { useFactory: () => new PostmarkTransport() });
 * ```
 */
export const MAIL_TRANSPORT = new InjectionToken<MailTransport>(
  'MAIL_TRANSPORT',
  {
    factory: () =>
      inject(MailConfig).transport === 'log'
        ? logTransport(inject(Logger).child('mail'))
        : new SmtpTransport(),
  },
);

dependsOn(MAIL_TRANSPORT, MailConfig);

function logTransport(log: Logger): MailTransport {
  return {
    send: ({ from, to, cc, bcc, subject, text }) => {
      const id = crypto.randomUUID();
      const recipients = [...to, ...cc, ...bcc].map(({ address }) => address);
      log.info('Message not sent: mail.transport is log', {
        id,
        from: from.address,
        to: recipients,
        subject,
        text,
      });
      return Promise.resolve({ id, rejected: [] });
    },
  };
}
