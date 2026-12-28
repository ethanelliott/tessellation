import type { Attachment, MailMessage } from './message.js';

/** An attachment whose content is text, in base64 when it was bytes. */
export type StoredAttachment = Attachment & { readonly content: string };

/** A message that JSON keeps as it is, for a job queue. `Mailer.send()` takes it. */
export type StoredMail = Omit<MailMessage, 'attachments' | 'html'> & {
  readonly html?: string;
  readonly attachments?: readonly StoredAttachment[];
};

/**
 * Makes a message fit for a job queue, which keeps its jobs as JSON: bytes
 * become base64 text. Keep large attachments in a storage instead, and attach
 * them in the worker.
 *
 * ```ts
 * export const Mails = defineQueue<StoredMail>('mails');
 * await inject(Mails).add(storedMail(message));
 * ```
 */
export function storedMail({
  attachments,
  html,
  ...message
}: MailMessage): StoredMail {
  return {
    ...message,
    ...(html === undefined
      ? {}
      : { html: typeof html === 'string' ? html : html.value }),
    ...(attachments === undefined
      ? {}
      : { attachments: attachments.map(storedAttachment) }),
  };
}

function storedAttachment(attachment: Attachment): StoredAttachment {
  const { content } = attachment;
  return typeof content === 'string'
    ? { ...attachment, content }
    : {
        ...attachment,
        content: Buffer.from(content).toString('base64'),
        encoding: 'base64',
      };
}
