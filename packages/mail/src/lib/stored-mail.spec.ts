import type { Json } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  Mailer,
  provideMail,
  provideTestMail,
  type StoredMail,
  storedMail,
  TestMailbox,
} from '../index.js';

describe('storedMail()', () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);

  it('survives being JSON, and arrives as it was', async () => {
    const mailbox = new TestMailbox();
    await using app = await createTestApplication({
      providers: [provideMail(), provideTestMail(mailbox)],
      config: { mail: { from: 'shop@example.com' } },
    });
    const stored = storedMail({
      to: 'ada@example.com',
      subject: 'Your order',
      text: 'Thanks.',
      html: { value: '<p>Thanks.</p>' },
      attachments: [
        { filename: 'logo.png', content: bytes, contentId: 'logo' },
        { filename: 'terms.txt', content: 'None.' },
      ],
    });

    await app
      .get(Mailer)
      .send(JSON.parse(JSON.stringify(stored)) as Json<StoredMail>);

    expect(mailbox.messages[0]).toMatchObject({
      html: '<p>Thanks.</p>',
      attachments: [
        {
          filename: 'logo.png',
          content: Buffer.from(bytes),
          contentId: 'logo',
        },
        { filename: 'terms.txt', content: 'None.' },
      ],
    });
    expect(mailbox.messages[0]?.attachments[0]).not.toHaveProperty('encoding');
    expectTypeOf<Json<StoredMail>>().toExtend<StoredMail>();
  });
});
