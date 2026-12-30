import { createECDH } from 'node:crypto';

import { expect, it } from 'vitest';

import { pushKeysOf, Vapid } from './vapid.js';

it.each([32, 31, 30])(
  'makes keys that belong together from a private key of %i bytes',
  (length) => {
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(Buffer.alloc(length, 7));
    const keys = pushKeysOf(pair);

    expect(Buffer.from(keys.privateKey, 'base64url')).toEqual(
      Buffer.concat([Buffer.alloc(32 - length), Buffer.alloc(length, 7)]),
    );
    expect(
      new Vapid({ ...keys, subject: 'mailto:ops@shop.example' }).authorization(
        'https://push.example/1',
      ),
    ).toContain(`k=${keys.publicKey}`);
  },
);
