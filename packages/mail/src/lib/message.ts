import type { Address, Mailbox } from './address.js';

export interface Attachment {
  /** The name to show and to save it under. */
  readonly filename: string;
  readonly content: string | Uint8Array;
  /** Set to `base64` when `content` is bytes as base64 text, as `storedMail()` makes it. */
  readonly encoding?: 'base64';
  /** Such as `application/pdf`. Defaults to one that fits the file name. */
  readonly contentType?: string;
  /** Shows it inside the message, where `html` has `<img src="cid:...">` with this id. */
  readonly contentId?: string;
}

export interface MailMessage {
  readonly to: Address | readonly Address[];
  readonly subject: string;
  /** The message as plain text, for readers and clients that show no HTML. */
  readonly text: string;
  /** The message as markup, such as `html` from `@tessellation/http` builds. Escape what users wrote. */
  readonly html?: string | { readonly value: string };
  /** Defaults to `mail.from`. */
  readonly from?: Address;
  readonly replyTo?: Address;
  readonly cc?: Address | readonly Address[];
  readonly bcc?: Address | readonly Address[];
  readonly attachments?: readonly Attachment[];
  /** Other headers, such as `List-Unsubscribe`. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** A message with its addresses checked and its sender filled in, as a `MailTransport` gets it. */
export interface OutgoingMessage {
  readonly from: Mailbox;
  readonly to: readonly Mailbox[];
  readonly cc: readonly Mailbox[];
  readonly bcc: readonly Mailbox[];
  readonly replyTo: Mailbox | undefined;
  readonly subject: string;
  readonly text: string;
  readonly html: string | undefined;
  readonly attachments: readonly Attachment[];
  readonly headers: Readonly<Record<string, string>>;
}
