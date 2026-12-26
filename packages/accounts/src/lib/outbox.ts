import { setImmediate as nextTurn } from 'node:timers/promises';

import { inject, Logger } from '@tessellation/core';
import type { MailMessage } from '@tessellation/mail';

export class Outbox implements AsyncDisposable {
  private readonly log = inject(Logger).child('accounts');
  private readonly sending = new Set<Promise<void>>();

  constructor(
    private readonly deliver: (message: MailMessage) => Promise<unknown>,
  ) {}

  add(compose: () => Promise<MailMessage> | MailMessage): void {
    const sent = this.send(compose);
    this.sending.add(sent);
    void sent.finally(() => this.sending.delete(sent));
  }

  dropped(): void {
    this.log.warn('Too many mails to one address; not sending another');
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.all(this.sending);
  }

  private async send(
    compose: () => Promise<MailMessage> | MailMessage,
  ): Promise<void> {
    try {
      await nextTurn();
      await this.deliver(await compose());
    } catch (error) {
      this.log.error('Could not send a mail about an account', { err: error });
    }
  }
}
