import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto';

import {
  type Application,
  createApplication,
  provideConfigValues,
  runInInjectionContext,
} from '@tessellation/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HttpError,
  type Passkey,
  type PasskeyLogin,
  type PasskeyOptions,
  passkeys,
  type Passkeys,
} from '../../index.js';

const origin = 'https://app.example.com';
const base: PasskeyOptions = {
  origin,
  name: 'Example',
  secret: 's'.repeat(32),
};
const ada = { id: 'user-1', name: 'ada@example.com' };

let app: Application;

beforeEach(async () => {
  app = createApplication({
    providers: [provideConfigValues({ logging: { level: 'silent' } })],
  });
  await app.start();
});

afterEach(async () => {
  vi.useRealTimers();
  await app.stop();
});

function run<T>(fn: () => Promise<T>): Promise<T> {
  return runInInjectionContext(app.injector, fn);
}

function head(major: number, length: number): Buffer {
  if (length < 24) {
    return Buffer.from([major * 32 + length]);
  }
  const bytes = Buffer.alloc(3);
  bytes.writeUInt8(major * 32 + 25);
  bytes.writeUInt16BE(length, 1);
  return bytes;
}

function cbor(value: unknown): Buffer {
  if (typeof value === 'number') {
    return value < 0 ? head(1, -1 - value) : head(0, value);
  }
  if (typeof value === 'string') {
    return Buffer.concat([head(3, value.length), Buffer.from(value)]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([head(2, value.byteLength), value]);
  }
  if (value instanceof Map) {
    return Buffer.concat([
      head(5, value.size),
      ...[...value].flat().map((item) => cbor(item)),
    ]);
  }
  throw new TypeError('not encoded');
}

type Kind = 'ec' | 'ed25519' | 'rsa';

function pairOf(kind: Kind): { privateKey: KeyObject; publicKey: KeyObject } {
  switch (kind) {
    case 'ec':
      return generateKeyPairSync('ec', { namedCurve: 'P-256' });
    case 'ed25519':
      return generateKeyPairSync('ed25519');
    case 'rsa':
      return generateKeyPairSync('rsa', { modulusLength: 2048 });
  }
}

function coseOf(kind: Kind, key: KeyObject): Map<number, unknown> {
  const jwk = key.export({ format: 'jwk' });
  const part = (name: 'x' | 'y' | 'n' | 'e'): Buffer =>
    Buffer.from(jwk[name] ?? '', 'base64url');
  switch (kind) {
    case 'ec':
      return new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, part('x')],
        [-3, part('y')],
      ]);
    case 'ed25519':
      return new Map<number, unknown>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, part('x')],
      ]);
    case 'rsa':
      return new Map<number, unknown>([
        [1, 3],
        [3, -257],
        [-1, part('n')],
        [-2, part('e')],
      ]);
  }
}

interface Changes {
  readonly origin?: string;
  readonly domain?: string;
  readonly type?: string;
  readonly flags?: number;
  readonly counter?: number;
  readonly userHandle?: string;
  readonly crossOrigin?: boolean;
  readonly extensions?: Map<string, unknown>;
  readonly transports?: unknown;
}

interface Device {
  readonly id: string;
  readonly cose: string;
  readonly spki: string;
  readonly make: (
    options: Record<string, unknown>,
    changes?: Changes,
  ) => Record<string, unknown>;
  readonly use: (
    options: Record<string, unknown>,
    changes?: Changes,
  ) => Record<string, unknown>;
}

function device(kind: Kind = 'ec'): Device {
  const id = randomBytes(16);
  const { privateKey, publicKey } = pairOf(kind);
  const clientData = (
    type: string,
    options: Record<string, unknown>,
    changes: Changes,
  ): Buffer =>
    Buffer.from(
      JSON.stringify({
        type: changes.type ?? type,
        challenge: options['challenge'],
        origin: changes.origin ?? origin,
        crossOrigin: changes.crossOrigin ?? false,
      }),
    );
  const header = (flags: number, changes: Changes): Buffer => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(changes.counter ?? 0);
    return Buffer.concat([
      createHash('sha256')
        .update(changes.domain ?? 'app.example.com')
        .digest(),
      Buffer.from([changes.flags ?? flags]),
      counter,
    ]);
  };
  const answer = (
    response: Record<string, unknown>,
  ): Record<string, unknown> => ({
    id: id.toString('base64url'),
    rawId: id.toString('base64url'),
    type: 'public-key',
    response,
  });
  return {
    id: id.toString('base64url'),
    cose: cbor(coseOf(kind, publicKey)).toString('base64url'),
    spki: publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64url'),
    make: (options, changes = {}) => {
      const authData = Buffer.concat([
        header(0x5d, changes),
        Buffer.alloc(16),
        Buffer.from([0, id.byteLength]),
        id,
        cbor(coseOf(kind, publicKey)),
        ...(changes.extensions === undefined ? [] : [cbor(changes.extensions)]),
      ]);
      return answer({
        transports: changes.transports,
        clientDataJSON: clientData(
          'webauthn.create',
          options,
          changes,
        ).toString('base64url'),
        attestationObject: cbor(
          new Map<string, unknown>([
            ['fmt', 'none'],
            ['attStmt', new Map()],
            ['authData', authData],
          ]),
        ).toString('base64url'),
      });
    },
    use: (options, changes = {}) => {
      const data = clientData('webauthn.get', options, changes);
      const authenticatorData = header(0x1d, changes);
      const signed = Buffer.concat([
        authenticatorData,
        createHash('sha256').update(data).digest(),
      ]);
      return answer({
        clientDataJSON: data.toString('base64url'),
        authenticatorData: authenticatorData.toString('base64url'),
        signature: sign(
          kind === 'ed25519' ? null : 'sha256',
          signed,
          privateKey,
        ).toString('base64url'),
        userHandle:
          changes.userHandle ?? Buffer.from(ada.id).toString('base64url'),
      });
    },
  };
}

async function refusal(attempt: Promise<unknown>): Promise<unknown> {
  try {
    await attempt;
  } catch (error) {
    if (error instanceof HttpError && error.cause instanceof Error) {
      return { status: error.status, reason: error.cause.message };
    }
    return error;
  }
  return 'accepted';
}

async function registered(
  keys: Passkeys,
  authenticator: Device,
): Promise<Passkey> {
  return run(() =>
    keys.register(authenticator.make(keys.registrationOptions(ada)), ada.id),
  );
}

function attempt(
  keys: Passkeys,
  answer: Record<string, unknown>,
  stored: Passkey | undefined,
): Promise<PasskeyLogin<Passkey>> {
  return run(() =>
    keys.login(answer, (id) => (id === stored?.id ? stored : undefined)),
  );
}

describe('passkeys()', () => {
  it.each(['ec', 'ed25519', 'rsa'] as const)(
    'makes a passkey with an %s key, and signs in with it',
    async (kind) => {
      const keys = passkeys(base);
      const phone = device(kind);

      const passkey = await registered(keys, phone);
      expect(passkey).toMatchObject({
        id: phone.id,
        userId: 'user-1',
        publicKey: phone.cose,
        counter: 0,
        backedUp: true,
      });

      const answer = phone.use(keys.loginOptions());
      expect(await attempt(keys, answer, passkey)).toEqual({
        passkey,
        counter: 0,
        backedUp: true,
      });
      expect(await refusal(attempt(keys, answer, passkey))).toEqual({
        status: 401,
        reason: 'The challenge was used before.',
      });
    },
  );

  it.each(['ec', 'ed25519', 'rsa'] as const)(
    'signs in with an %s key in the form that earlier versions returned',
    async (kind) => {
      const keys = passkeys(base);
      const phone = device(kind);
      const passkey = await registered(keys, phone);

      expect(
        await refusal(
          attempt(keys, phone.use(keys.loginOptions()), {
            ...passkey,
            publicKey: phone.spki,
          }),
        ),
      ).toBe('accepted');
    },
  );

  it('leaves out what a device adds after the key', async () => {
    const keys = passkeys(base);
    const phone = device();
    const made = phone.make(keys.registrationOptions(ada), {
      flags: 0xdd,
      extensions: new Map([['credProtect', 2]]),
    });

    await expect(run(() => keys.register(made, ada.id))).resolves.toMatchObject(
      { publicKey: phone.cose },
    );
  });

  it('says at every login whether the passkey is synced by then', async () => {
    const keys = passkeys(base);
    const phone = device();
    const made = phone.make(keys.registrationOptions(ada), { flags: 0x45 });
    const passkey = await run(() => keys.register(made, ada.id));
    expect(passkey.backedUp).toBe(false);

    const login = await attempt(keys, phone.use(keys.loginOptions()), passkey);

    expect(login.backedUp).toBe(true);
  });

  it.each([
    [
      ['internal', 'hybrid', 'internal'],
      ['internal', 'hybrid'],
    ],
    [['smart-card', 'a new one', 7, '<b>'], ['smart-card']],
    [Array.from('abcdefghijklm'), Array.from('abcdefghij')],
    ['usb', []],
    [undefined, []],
  ])('returns the transports %j as %j', async (transports, expected) => {
    const keys = passkeys(base);
    const made = device().make(keys.registrationOptions(ada), { transports });

    const passkey = await run(() => keys.register(made, ada.id));

    expect(passkey.transports).toEqual(expected);
  });

  it('gives browsers the transports back', () => {
    const keys = passkeys(base);
    const known = [
      { id: 'k1', transports: ['usb'] },
      { id: 'k2', transports: [] },
      { id: 'k3', transports: null },
    ];
    const sent = [
      { type: 'public-key', id: 'k1', transports: ['usb'] },
      { type: 'public-key', id: 'k2' },
      { type: 'public-key', id: 'k3' },
    ];

    expect(keys.loginOptions(known)['allowCredentials']).toEqual(sent);
    expect(keys.registrationOptions(ada, known)['excludeCredentials']).toEqual(
      sent,
    );
  });

  it('gives browsers what they need', () => {
    const keys = passkeys({
      ...base,
      origin: [origin, 'https://example.com'],
      domain: 'example.com',
      userVerification: 'preferred',
      timeout: '1m',
    });
    expect(keys.registrationOptions(ada, [{ id: 'k1' }])).toEqual({
      rp: { id: 'example.com', name: 'Example' },
      user: {
        id: Buffer.from('user-1').toString('base64url'),
        name: 'ada@example.com',
        displayName: 'ada@example.com',
      },
      challenge: expect.stringMatching(/^[\w-]{72}$/),
      pubKeyCredParams: [-8, -7, -257].map((alg) => ({
        type: 'public-key',
        alg,
      })),
      timeout: 60_000,
      excludeCredentials: [{ type: 'public-key', id: 'k1' }],
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'preferred',
      },
      attestation: 'none',
    });
    expect(keys.loginOptions([{ id: 'k1' }])).toMatchObject({
      rpId: 'example.com',
      allowCredentials: [{ type: 'public-key', id: 'k1' }],
    });
  });

  const changes: [string, Changes][] = [
    [
      'The passkey was used on https://evil.example.',
      { origin: 'https://evil.example' },
    ],
    [`The passkey was used on ${origin}.`, { crossOrigin: true }],
    ['The passkey is not for app.example.com.', { domain: 'evil.example' }],
    ['The device did not check who is using it.', { flags: 0x41 }],
    ['The device did not check who is using it.', { flags: 0x44 }],
  ];

  it.each(changes)('refuses one because: %s', async (reason, change) => {
    const keys = passkeys(base);
    const phone = device();
    const made = phone.make(keys.registrationOptions(ada), change);
    expect(await refusal(run(() => keys.register(made, ada.id)))).toEqual({
      status: 400,
      reason,
    });

    const passkey = await registered(keys, phone);
    const flags =
      change.flags === undefined ? {} : { flags: change.flags - 0x40 };
    const used = phone.use(keys.loginOptions(), { ...change, ...flags });
    expect(await refusal(attempt(keys, used, passkey))).toEqual({
      status: 401,
      reason,
    });
  });

  it('ties each challenge to its purpose, its user and its time', async () => {
    const keys = passkeys(base);
    const phone = device();
    const tooOld = {
      status: 400,
      reason: 'The challenge is too old, or for something else.',
    };
    const register = (
      options: Record<string, unknown>,
      userId = ada.id,
    ): Promise<unknown> =>
      refusal(run(() => keys.register(phone.make(options), userId)));

    const options = keys.registrationOptions(ada);
    expect(await register(options, 'user-2')).toEqual(tooOld);
    expect(await register(keys.loginOptions())).toEqual(tooOld);
    expect(await register({ challenge: 'made-up' })).toEqual(tooOld);
    const elsewhere = passkeys({ ...base, secret: 'x'.repeat(32) });
    expect(await register(elsewhere.registrationOptions(ada))).toEqual(tooOld);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 301_000 });
    expect(await register(options)).toEqual(tooOld);
  });

  it('refuses a passkey of someone else, or that was copied', async () => {
    const keys = passkeys(base);
    const phone = device();
    const passkey = await registered(keys, phone);
    const use = (
      change: Changes,
      stored: Passkey | undefined = passkey,
    ): Promise<unknown> =>
      refusal(attempt(keys, phone.use(keys.loginOptions(), change), stored));

    expect(await use({ userHandle: 'b3RoZXI' })).toMatchObject({
      reason: 'The passkey belongs to another user.',
    });
    expect(await use({ counter: 4 }, { ...passkey, counter: 4 })).toMatchObject(
      {
        reason: expect.stringContaining('may have been copied'),
      },
    );
    expect(await use({ counter: 5 }, { ...passkey, counter: 4 })).toBe(
      'accepted',
    );
    expect(await use({ type: 'webauthn.create' })).toMatchObject({
      status: 401,
    });
    const { publicKey } = await registered(keys, device());
    expect(await use({}, { ...passkey, publicKey })).toMatchObject({
      reason: 'The signature is not valid.',
    });
    expect(
      await refusal(attempt(keys, phone.use(keys.loginOptions()), undefined)),
    ).toMatchObject({ reason: 'No passkey is stored under this id.' });
  });

  it.each(['ec', 'ed25519', 'rsa'] as const)(
    'signs in with a passkey that another library stored, with an %s key',
    async (kind) => {
      const keys = passkeys(base);
      const phone = device(kind);
      const handle = randomBytes(32);
      const stored: Passkey = {
        id: phone.id,
        userId: ada.id,
        publicKey: phone.cose,
        counter: 0,
        userHandle: handle.toString('base64'),
      };
      const use = (
        userHandle: string | undefined,
        passkey: Passkey,
      ): Promise<unknown> =>
        refusal(
          attempt(
            keys,
            phone.use(keys.loginOptions(), { userHandle }),
            passkey,
          ),
        );

      const sent = handle.toString('base64url');
      expect(await use(sent, stored)).toBe('accepted');
      expect(await use(undefined, { ...stored, userHandle: null })).toBe(
        'accepted',
      );
      const other = {
        status: 401,
        reason: 'The passkey belongs to another user.',
      };
      expect(await use(sent, { ...stored, userHandle: null })).toEqual(other);
      expect(await use(undefined, stored)).toEqual(other);
      expect(
        await use(sent, { ...stored, publicKey: device(kind).cose }),
      ).toEqual({ status: 401, reason: 'The signature is not valid.' });
    },
  );

  it.each(['', 'bm90IGEga2V5', 'MAAA'])(
    'says so when it cannot read the stored key %j',
    async (publicKey) => {
      const keys = passkeys(base);
      const phone = device();
      const passkey = { ...(await registered(keys, phone)), publicKey };

      expect(
        await refusal(attempt(keys, phone.use(keys.loginOptions()), passkey)),
      ).toMatchObject({
        message: expect.stringContaining(
          `The public key stored for the passkey ${phone.id} could not be read`,
        ),
      });
    },
  );

  it('refuses what it cannot read, but not for a mistake in find', async () => {
    const keys = passkeys(base);
    const phone = device();
    const made = phone.make(keys.registrationOptions(ada));
    const response = made['response'] as Record<string, string>;
    const attestation = Buffer.from(response['attestationObject'], 'base64url');
    const broken = [
      undefined,
      {},
      { id: 'x', response: {} },
      { ...made, id: 'other' },
      { ...made, response: { ...response, clientDataJSON: 'e30' } },
      { ...made, response: { ...response, clientDataJSON: 'bm90IGpzb24' } },
      ...Array.from({ length: attestation.byteLength }, (_, length) => ({
        ...made,
        response: {
          ...response,
          attestationObject: attestation
            .subarray(0, length)
            .toString('base64url'),
        },
      })),
      ...[0xbf, 0xc0, 0x9b, 0x81].map((byte) => ({
        ...made,
        response: {
          ...response,
          attestationObject: Buffer.alloc(64, byte).toString('base64url'),
        },
      })),
    ];
    for (const credential of broken) {
      expect(
        await refusal(run(() => keys.register(credential, ada.id))),
      ).toMatchObject({ status: 400 });
    }

    const mistake = new TypeError('no such table');
    expect(
      await refusal(
        run(() =>
          keys.login(phone.use(keys.loginOptions()), () => {
            throw mistake;
          }),
        ),
      ),
    ).toBe(mistake);
  });

  it('checks its options', () => {
    expect(() => passkeys({ ...base, secret: 'short' })).toThrow('32 bytes');
    expect(() => passkeys({ ...base, origin: 'example.com' })).toThrow(
      'needs an origin',
    );
    expect(() => passkeys({ ...base, origin: [] })).toThrow('needs a domain');
    expect(() => passkeys({ ...base, domain: 'other.com' })).toThrow(
      '"other.com" does not',
    );
    expect(() =>
      passkeys(base).registrationOptions({ ...ada, id: 'x'.repeat(65) }),
    ).toThrow('1 to 64 bytes');
  });
});
