import { createDecipheriv, createECDH, type ECDH, hkdfSync } from 'node:crypto';

import { publicFetch } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  createPushKeys,
  HttpServer,
  jwtVerifier,
  provideHttp,
  provideRoutes,
  provideWebPush,
  type PushTarget,
  reply,
  routes,
  upload,
  WebPush,
} from '../../index.js';
import { encryptPush } from './encrypt-push.js';
import { Vapid } from './vapid.js';

const RFC = {
  sender: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  keys: {
    p256dh:
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  },
  text: 'When I grow up, I want to be a watermelon',
  encrypted:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const AUTH = Buffer.alloc(16, 7);

class Browser {
  private readonly pair: ECDH = createECDH('prime256v1');

  constructor() {
    this.pair.generateKeys();
  }

  at(endpoint: string): PushTarget {
    return {
      endpoint,
      keys: {
        p256dh: this.pair.getPublicKey('base64url'),
        auth: AUTH.toString('base64url'),
      },
    };
  }

  read(body: Uint8Array): unknown {
    const salt = body.subarray(0, 16);
    const sender = body.subarray(21, 86);
    const derive = (
      from: ArrayBuffer | Uint8Array,
      salted: Uint8Array,
      rest: [string | Uint8Array, number],
    ): ArrayBuffer => hkdfSync('sha256', new Uint8Array(from), salted, ...rest);
    const shared = derive(this.pair.computeSecret(sender), AUTH, [
      Buffer.concat([
        Buffer.from('WebPush: info\0'),
        this.pair.getPublicKey(),
        sender,
      ]),
      32,
    ]);
    const cipher = createDecipheriv(
      'aes-128-gcm',
      new Uint8Array(
        derive(shared, salt, ['Content-Encoding: aes128gcm\0', 16]),
      ),
      new Uint8Array(derive(shared, salt, ['Content-Encoding: nonce\0', 12])),
    );
    cipher.setAuthTag(body.subarray(-16));
    const text = Buffer.concat([
      cipher.update(body.subarray(86, -16)),
      cipher.final(),
    ]);
    return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString());
  }
}

interface Received {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: Uint8Array;
}

const keys = createPushKeys();

async function start(timeout = '10s'): Promise<{
  app: TestApplication;
  origin: string;
  received: Received[];
}> {
  const received: Received[] = [];
  const app = await createTestApplication({
    config: {
      http: { transport: 'node', port: 0, host: '127.0.0.1' },
      webPush: { ...keys, timeout },
    },
    providers: [
      provideHttp(),
      provideWebPush(
        { subject: 'mailto:ops@shop.example' },
        { fetch: publicFetch({ allow: ['127.0.0.1'] }) },
      ),
      provideRoutes(
        routes('/', (r) => [
          r.post('/send', {
            body: upload(),
            handler: async ({ request, body }) => {
              received.push({
                headers: request.headers,
                body: await body.bytes(),
              });
              return reply(201, undefined);
            },
          }),
          r.post('/gone', { handler: () => reply(410, undefined) }),
          r.post('/busy', { handler: () => reply(429, undefined) }),
          r.post('/slow', {
            handler: () =>
              new Promise<void>((resolve) => setTimeout(resolve, 400)),
          }),
        ]),
      ),
    ],
  });
  onTestFinished(() => app.stop());
  const { port } = app.get(HttpServer);
  return { app, origin: `http://127.0.0.1:${port}`, received };
}

describe('web push', () => {
  it('encrypts as RFC 8291 does', () => {
    const sender = createECDH('prime256v1');
    sender.setPrivateKey(RFC.sender, 'base64url');
    expect(
      encryptPush(Buffer.from(RFC.text), RFC.keys, {
        salt: Buffer.from(RFC.salt, 'base64url'),
        sender,
      }).toString('base64url'),
    ).toBe(RFC.encrypted);
  });

  it('sends what the browser can read, signed for its push service', async () => {
    const { app, origin, received } = await start();
    const browser = new Browser();
    const push = app.get(WebPush);
    const target = browser.at(`${origin}/send`);
    await push.send(target, { title: 'Žluťoučký kůň' }, { topic: 'order-7' });
    await push.send(target, 'x'.repeat(3991), { ttl: 0, urgency: 'high' });

    expect(received.map(({ body }) => browser.read(body))).toEqual([
      { title: 'Žluťoučký kůň' },
      'x'.repeat(3991),
    ]);
    const [first, second] = received;
    expect(first.headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      ttl: '2419200',
      urgency: 'normal',
      topic: 'order-7',
    });
    expect(second.headers).toMatchObject({ ttl: '0', urgency: 'high' });
    expect(second.headers['topic']).toBeUndefined();

    const [, token, key] =
      /^vapid t=(.+), k=(.+)$/.exec(first.headers['authorization'] ?? '') ?? [];
    expect(key).toBe(push.publicKey);
    expect(second.headers['authorization']).toBe(
      first.headers['authorization'],
    );
    const point = Buffer.from(key, 'base64url');
    const claims = await jwtVerifier({
      algorithms: ['ES256'],
      audience: origin,
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    })(token);
    expect(claims).toMatchObject({ sub: 'mailto:ops@shop.example' });
  });

  it('keeps its signature for a push service, but not for any number of them', () => {
    const vapid = new Vapid({
      ...createPushKeys(),
      subject: 'mailto:ops@example.com',
    });
    const sign = (host: string): string =>
      vapid.authorization(`https://${host}/send/1`);
    const signed = sign('push.example.com');
    expect(sign('push.example.com')).toBe(signed);

    for (let index = 0; index < 100; index += 1) {
      sign(`${index}.example.com`);
    }

    expect(sign('99.example.com')).toBe(sign('99.example.com'));
    expect(sign('push.example.com')).not.toBe(signed);
  });

  it('throws unless the push service took the message', async () => {
    const { app, origin } = await start();
    const browser = new Browser();
    const push = app.get(WebPush);
    const send = (path: string): Promise<void> =>
      push.send(browser.at(`${origin}${path}`), 'hi');
    await expect(send('/gone')).rejects.toMatchObject({ gone: true });
    await expect(send('/busy')).rejects.toMatchObject({
      status: 429,
      gone: false,
    });
    await expect(
      push.send(browser.at('http://10.0.0.1/'), 'hi'),
    ).rejects.toThrow('10.0.0.1 could not be reached');
    await expect(
      push.send(browser.at(origin), 'x'.repeat(4000)),
    ).rejects.toThrow('3993 bytes at most');
    await expect(
      push.send(browser.at(origin), 'hi', { topic: 'no spaces' }),
    ).rejects.toThrow('A push topic');
  });

  it('throws when the push service does not answer in time', async () => {
    const { app, origin } = await start('50ms');

    await expect(
      app.get(WebPush).send(new Browser().at(`${origin}/slow`), 'hi'),
    ).rejects.toThrow('did not answer in time');
  });

  it.each([
    [{}, 'webPush.publicKey is not set'],
    [
      {
        ...createPushKeys(),
        privateKey: keys.privateKey,
        subject: 'mailto:a@b',
      },
      'does not belong to',
    ],
  ])('does not start with keys %#', async (values, message) => {
    await expect(
      createTestApplication({ providers: [provideWebPush(values)] }),
    ).rejects.toThrow(message);
  });
});
