import {
  type ConfigValues,
  currentSignal,
  type Histogram,
  inject,
  Logger,
  MetricsRegistry,
  onStart,
  provideConfig,
  provideDoctorCheck,
  type Provider,
  Tracer,
} from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { type Address, type Mailbox, mailbox, mailboxes } from './address.js';
import { MailConfig } from './config.js';
import type { Attachment, MailMessage, OutgoingMessage } from './message.js';
import { MAIL_TRANSPORT, type MailReceipt } from './transport.js';

/**
 * Sends email.
 *
 * ```ts
 * await inject(Mailer).send({
 *   to: { name: user.name, address: user.email },
 *   subject: 'Welcome',
 *   text: `Hello ${user.name}, good to have you.`,
 * });
 * ```
 */
export class Mailer {
  private readonly transport = inject(MAIL_TRANSPORT);
  private readonly settings = inject(MailConfig);
  private readonly tracer = inject(Tracer);
  private readonly log = inject(Logger).child('mail');
  private readonly durations: Histogram = inject(MetricsRegistry).histogram(
    'mail_send_duration_seconds',
    'Time to hand a message to the mail server in seconds, by outcome.',
    { labels: ['outcome'], unit: 's' },
  );

  /**
   * Sends one message to all its recipients, and resolves once the server
   * took it. Throws a `MailError` when it did not.
   */
  async send(message: MailMessage): Promise<MailReceipt> {
    const outgoing = this.outgoing(message);
    return this.tracer.span('mail send', () => this.timed(outgoing), {
      kind: 'client',
    });
  }

  private async timed(message: OutgoingMessage): Promise<MailReceipt> {
    const started = performance.now();
    const signal = currentSignal();
    signal?.throwIfAborted();
    let outcome = 'failure';
    try {
      const receipt = await this.transport.send(message);
      outcome = 'success';
      this.log.debug('Message sent', { id: receipt.id });
      if (receipt.rejected.length > 0) {
        this.log.warn('The mail server refused some recipients', {
          id: receipt.id,
          rejected: receipt.rejected.length,
        });
      }
      return receipt;
    } catch (error) {
      if (signal?.aborted === true && error === signal.reason) {
        outcome = 'interrupted';
      }
      throw error;
    } finally {
      this.durations.observe((performance.now() - started) / 1000, { outcome });
    }
  }

  private outgoing(message: MailMessage): OutgoingMessage {
    const { subject, text, html, replyTo, attachments, headers } = message;
    const to = mailboxes(message.to);
    const cc = mailboxes(message.cc);
    const bcc = mailboxes(message.bcc);
    if (to.length + cc.length + bcc.length === 0) {
      throw new TypeError('The message has no recipients.');
    }
    return {
      from: this.sender(message.from),
      to,
      cc,
      bcc,
      replyTo: replyTo === undefined ? undefined : mailbox(replyTo),
      subject,
      text,
      html: typeof html === 'object' ? html.value : html,
      attachments: (attachments ?? []).map(decoded),
      headers: headers ?? {},
    };
  }

  private sender(from: Address | undefined): Mailbox {
    const sender = from ?? this.settings.from;
    if (sender === undefined) {
      throw new TypeError(
        'The message has no sender: set mail.from, or pass from.',
      );
    }
    return mailbox(sender);
  }
}

dependsOn(Mailer, MailConfig);

/**
 * Sends email with `Mailer`, over SMTP or `MAIL_TRANSPORT`. `settings` are
 * defaults that the `mail` config section overrides.
 *
 * ```ts
 * providers: [provideMail({ from: 'Shop <hello@shop.example>' })];
 * ```
 */
export function provideMail(
  settings?: ConfigValues<typeof MailConfig>,
): Provider[] {
  return [
    provideConfig(MailConfig, settings),
    provideDoctorCheck({
      name: 'mail',
      run: () =>
        inject(MailConfig).transport === 'log'
          ? [
              {
                level: 'problem',
                message:
                  'Mails are written to the log, not sent (mail.transport).',
                fix: 'Set it to smtp.',
              },
            ]
          : [],
    }),
    Mailer,
    onStart(() => {
      inject(Mailer);
      return undefined;
    }),
  ];
}

function decoded({ encoding, content, ...attachment }: Attachment): Attachment {
  return {
    ...attachment,
    content:
      encoding === 'base64' && typeof content === 'string'
        ? Buffer.from(content, 'base64')
        : content,
  };
}
