export type { Address, Mailbox } from './lib/address.js';
export { MailConfig, type MailSettings } from './lib/config.js';
export { MailError } from './lib/mail-error.js';
export { Mailer, provideMail } from './lib/mailer.js';
export type {
  Attachment,
  MailMessage,
  OutgoingMessage,
} from './lib/message.js';
export {
  type StoredAttachment,
  type StoredMail,
  storedMail,
} from './lib/stored-mail.js';
export { provideTestMail, TestMailbox } from './lib/test-mailbox.js';
export {
  MAIL_TRANSPORT,
  type MailReceipt,
  type MailTransport,
} from './lib/transport.js';
