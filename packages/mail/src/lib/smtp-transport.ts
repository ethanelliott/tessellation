import { currentSignal, inject } from '@tessellation/core';
import { parsedUrl } from '@tessellation/core/integration';
import { createTransport, type Mail, type SMTPPoolOptions } from 'nodemailer';

import { MailConfig, type MailSettings } from './config.js';
import { Interruption, letGoOnceSent } from './interruption.js';
import { MailError } from './mail-error.js';
import type { Attachment, OutgoingMessage } from './message.js';
import type { MailReceipt, MailTransport } from './transport.js';

export class SmtpTransport implements MailTransport, AsyncDisposable {
  private readonly pool = connect(inject(MailConfig));
  private readonly sending = new Set<Promise<MailReceipt>>();

  async send(message: OutgoingMessage): Promise<MailReceipt> {
    const sending = this.deliver(message);
    this.sending.add(sending);
    try {
      return await sending;
    } finally {
      this.sending.delete(sending);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.allSettled(this.sending);
    this.pool.close();
  }

  private async deliver(message: OutgoingMessage): Promise<MailReceipt> {
    const { to, cc, bcc, replyTo, html, attachments } = message;
    using interruption = new Interruption(currentSignal());
    try {
      const { messageId, rejected } = await this.pool.sendMail({
        ...message,
        to: [...to],
        cc: [...cc],
        bcc: [...bcc],
        replyTo,
        html,
        attachments: attachments.map(attachment),
        disableFileAccess: true,
        disableUrlAccess: true,
        signal: interruption.signal,
      });
      return { id: messageId, rejected: (rejected ?? []).map(String) };
    } catch (error) {
      interruption.signal.throwIfAborted();
      throw failure(error);
    }
  }
}

function attachment({
  filename,
  content,
  contentType,
  contentId,
}: Attachment): object {
  return {
    filename,
    content: typeof content === 'string' ? content : Buffer.from(content),
    contentType,
    cid: contentId,
  };
}

function connect(settings: MailSettings): Mail {
  const url =
    settings.url === undefined
      ? undefined
      : parsedUrl(settings.url.reveal(), 'mail.url');
  const host = url?.hostname.replace(/^\[(.*)\]$/, '$1') ?? settings.host;
  if (host === undefined) {
    throw new Error(
      'There is no mail server: set mail.url or mail.host, or set mail.transport to log.',
    );
  }
  const tls =
    url?.protocol === 'smtps:' ? 'implicit' : (settings.tls ?? 'starttls');
  const { maxConnections, timeout } = settings;
  const port = url === undefined || url.port === '' ? settings.port : url.port;
  const options: SMTPPoolOptions & { pool: true } = {
    pool: true,
    host,
    port: Number(port ?? (tls === 'implicit' ? 465 : 587)),
    secure: tls === 'implicit',
    requireTLS: tls === 'starttls',
    ignoreTLS: tls === 'off',
    maxConnections,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
    ...credentials(settings, url),
  };
  return createTransport(options).use('stream', letGoOnceSent);
}

function credentials(
  settings: MailSettings,
  url: URL | undefined,
): Pick<SMTPPoolOptions, 'auth'> {
  const user = fromUrl(url?.username) ?? settings.username;
  if (user === undefined) {
    return {};
  }
  const pass = fromUrl(url?.password) ?? settings.password?.reveal() ?? '';
  return { auth: { user, pass } };
}

function fromUrl(part = ''): string | undefined {
  return part === '' ? undefined : decodeURIComponent(part);
}

const UNREACHABLE = new Set([
  'ECONNECTION',
  'EDNS',
  'EMAXLIMIT',
  'ESOCKET',
  'ETIMEDOUT',
]);

function failure(error: unknown): MailError {
  return new MailError(
    'The mail server did not take the message.',
    isTemporary(error),
    { cause: error },
  );
}

function isTemporary(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  if ('responseCode' in error && typeof error.responseCode === 'number') {
    return error.responseCode < 500;
  }
  return 'code' in error && UNREACHABLE.has(String(error.code));
}
