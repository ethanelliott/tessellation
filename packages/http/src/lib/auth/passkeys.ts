import { type KeyObject, verify } from 'node:crypto';

import { inject, settings } from '@tessellation/core';

import { HttpError } from '../errors.js';
import { IDEMPOTENCY_STORE } from '../idempotency.js';
import { isJsonObject } from '../json.js';
import { PasskeyChallenges } from './passkey-challenge.js';
import {
  attestedData,
  type AuthenticatorData,
  authenticatorDataOf,
  bytesOf,
  clientDataOf,
  PasskeyError,
  publicKeyFrom,
  reading,
  sha256,
  textOf,
} from './passkey-data.js';

type MaybePromise<T> = T | Promise<T>;

export interface PasskeyOptions {
  /** The origin of the pages that ask for passkeys, such as `https://app.example.com`, or several. */
  origin: string | readonly string[];
  /** Signs the challenges: at least 32 bytes, the same in every instance. */
  secret: string | Uint8Array;
  /** The application's name, which browsers show. */
  name: string;
  /**
   * The domain that passkeys belong to, which cannot be changed later.
   * Defaults to the first origin's host; a parent domain covers its subdomains.
   */
  domain?: string;
  /** `required`, the default, has the device check who is using it, by a fingerprint or PIN. */
  userVerification?: 'required' | 'preferred';
  /** How long the user has to answer. Defaults to `5m`. */
  timeout?: settings.Duration;
}

/** The user a passkey is made for. */
export interface PasskeyUser {
  /** At most 64 bytes, and no personal data such as an email address. */
  readonly id: string;
  /** Tells accounts apart in the browser, such as an email address. */
  readonly name: string;
  /** Defaults to `name`. */
  readonly displayName?: string;
}

/** What to store for a passkey: a user can have several. */
export interface Passkey {
  /** Unique among all passkeys. */
  readonly id: string;
  readonly userId: string;
  /** The COSE key in base64url, as `register()` returns it. An SPKI key, which it returned before, works too. */
  readonly publicKey: string;
  /** How often it was used, as far as the device tells. */
  readonly counter: number;
  /** For a passkey that another library made: the user id it gave the browser, in base64url. */
  readonly userHandle?: string | null;
  /** How the browser can reach it, as `register()` returns it: `internal`, `hybrid`, `usb` and so on. */
  readonly transports?: readonly string[] | null;
}

/** A passkey just made, by `register()`. */
export interface NewPasskey extends Passkey {
  /** Whether it is synced, and so outlives the device. That can change: `login()` says what it is by then. */
  readonly backedUp: boolean;
  /** To store and pass to `loginOptions()` and `registrationOptions()`. Empty when the browser didn't say. */
  readonly transports: readonly string[];
}

/** A passkey that signed its user in, by `login()`. */
export interface PasskeyLogin<P extends Passkey> {
  readonly passkey: P;
  /** To store in place of the passkey's `counter`. */
  readonly counter: number;
  /** Whether it is synced by now, to store in place of what `register()` returned. */
  readonly backedUp: boolean;
}

/** A passkey the user has, for the options sent to the browser. With `transports`, it knows how to reach it. */
export type KnownPasskey = Pick<Passkey, 'id' | 'transports'>;

/** Makes and checks passkeys, from `passkeys()`. */
export interface Passkeys {
  /** The options to make a passkey for `user` with, other than the ones they have. */
  registrationOptions: (
    user: PasskeyUser,
    existing?: readonly KnownPasskey[],
  ) => Record<string, unknown>;
  /** Checks what the browser made for the signed-in user, and returns the passkey to store. Throws 400 when it is not valid. */
  register: (credential: unknown, userId: string) => Promise<NewPasskey>;
  /** The options to sign in with: any passkey the browser has for the domain, or only those of `allowed`. */
  loginOptions: (allowed?: readonly KnownPasskey[]) => Record<string, unknown>;
  /** Checks what the browser signed with the passkey that `find` returns for its id. Throws 401 when it is not valid. */
  login: <P extends Passkey>(
    credential: unknown,
    find: (id: string) => MaybePromise<P | undefined>,
  ) => Promise<PasskeyLogin<P>>;
}

interface Policy {
  readonly origins: readonly string[];
  readonly domain: string;
  readonly name: string;
  readonly userVerification: 'required' | 'preferred';
  readonly timeout: number;
  readonly challenges: PasskeyChallenges;
}

interface Answer {
  readonly id: string;
  readonly response: Readonly<Record<string, unknown>>;
}

interface Expected {
  readonly type: 'webauthn.create' | 'webauthn.get';
  readonly purpose: string;
}

const LEAST_SECRET_BYTES = 32;
const LONGEST_USER_ID = 64;
const TRANSPORT = /^[a-z][a-z-]{0,31}$/;
const MOST_TRANSPORTS = 10;
const ALGORITHMS = [-8, -7, -257];
const LOGIN: Expected = { type: 'webauthn.get', purpose: 'login' };

/**
 * Signs users in with passkeys: a fingerprint, face or PIN on their device in
 * place of a password.
 *
 * ```ts
 * const keys = passkeys({ origin: 'https://app.example.com', name: 'Example', secret });
 *
 * r.post('/passkeys/login/options', { handler: () => keys.loginOptions() });
 * r.post('/passkeys/login', {
 *   body: z.unknown(),
 *   handler: async ({ body }) => {
 *     const { passkey, counter, backedUp } = await keys.login(body, (id) => stored.byId(id));
 *     await stored.update({ id: passkey.id }, { counter, backedUp });
 *     await signIn({ id: passkey.userId });
 *     return noContent();
 *   },
 * });
 * ```
 */
export function passkeys(options: PasskeyOptions): Passkeys {
  const policy = policyOf(options);
  const { challenges, domain, timeout, userVerification } = policy;

  return {
    registrationOptions: (user, existing = []) => ({
      rp: { id: domain, name: policy.name },
      user: {
        id: userHandle(user.id),
        name: user.name,
        displayName: user.displayName ?? user.name,
      },
      challenge: challenges.issue(registration(user.id).purpose),
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
      timeout,
      excludeCredentials: existing.map(descriptor),
      authenticatorSelection: { residentKey: 'required', userVerification },
      attestation: 'none',
    }),
    register: (credential, userId) =>
      checking(400, () => register(policy, credential, userId)),
    loginOptions: (allowed = []) => ({
      challenge: challenges.issue(LOGIN.purpose),
      timeout,
      rpId: domain,
      allowCredentials: allowed.map(descriptor),
      userVerification,
    }),
    login: (credential, find) =>
      checking(401, () => login(policy, credential, find)),
  };
}

function policyOf(options: PasskeyOptions): Policy {
  const origins =
    typeof options.origin === 'string' ? [options.origin] : options.origin;
  for (const origin of origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
      throw new Error(
        `passkeys() needs an origin such as https://app.example.com, not ${origin}.`,
      );
    }
  }
  const hosts = origins.map((origin) => new URL(origin).hostname);
  const domain = options.domain ?? hosts.at(0) ?? '';
  const outside = hosts.find(
    (host) => host !== domain && !host.endsWith(`.${domain}`),
  );
  if (domain === '' || outside !== undefined) {
    throw new Error(
      `passkeys() needs a domain that covers its origins; ${JSON.stringify(domain)} does not.`,
    );
  }
  const secret = Buffer.from(options.secret);
  if (secret.byteLength < LEAST_SECRET_BYTES) {
    throw new Error(
      `passkeys() needs a secret of at least ${LEAST_SECRET_BYTES} bytes; this one has ${secret.byteLength}.`,
    );
  }
  const timeout = settings.toMilliseconds(
    options.timeout ?? '5m',
    'passkeys() timeout',
  );
  return {
    origins,
    domain,
    name: options.name,
    userVerification: options.userVerification ?? 'required',
    timeout,
    challenges: new PasskeyChallenges(secret, timeout),
  };
}

async function checking<T>(
  status: 400 | 401,
  check: () => Promise<T>,
): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof PasskeyError) {
      throw new HttpError(status, 'The passkey was not accepted.', {
        cause: error,
        code: 'invalid_passkey',
      });
    }
    throw error;
  }
}

async function register(
  policy: Policy,
  credential: unknown,
  userId: string,
): Promise<NewPasskey> {
  const { id, response } = answerOf(credential);
  const clientData = bytesOf(response, 'clientDataJSON');
  const data = reading(() =>
    attestedData(bytesOf(response, 'attestationObject')),
  );
  const challenge = checked(policy, registration(userId), { clientData, data });
  if (data.credential?.id !== id) {
    throw new PasskeyError('The passkey does not match its id.');
  }
  await spend(challenge, policy);
  return {
    id,
    userId,
    publicKey: data.credential.publicKey.toString('base64url'),
    counter: data.counter,
    backedUp: data.backedUp,
    transports: transportsOf(response),
  };
}

async function login<P extends Passkey>(
  policy: Policy,
  credential: unknown,
  find: (id: string) => MaybePromise<P | undefined>,
): Promise<PasskeyLogin<P>> {
  const { id, response } = answerOf(credential);
  const clientData = bytesOf(response, 'clientDataJSON');
  const signedData = bytesOf(response, 'authenticatorData');
  const data = reading(() => authenticatorDataOf(signedData));
  const challenge = checked(policy, LOGIN, { clientData, data });
  const passkey = await find(id);
  if (passkey?.id !== id) {
    throw new PasskeyError('No passkey is stored under this id.');
  }
  const handle = response['userHandle'];
  if (typeof handle === 'string' && !isHandleOf(passkey, handle)) {
    throw new PasskeyError('The passkey belongs to another user.');
  }
  const signed = Buffer.concat([signedData, sha256(clientData)]);
  if (!isSigned(passkey, signed, bytesOf(response, 'signature'))) {
    throw new PasskeyError('The signature is not valid.');
  }
  const { counter, backedUp } = data;
  if ((counter > 0 || passkey.counter > 0) && counter <= passkey.counter) {
    throw new PasskeyError(
      'The counter did not go up, so the passkey may have been copied.',
    );
  }
  await spend(challenge, policy);
  return { passkey, counter, backedUp };
}

function checked(
  { origins, domain, challenges, userVerification }: Policy,
  { type, purpose }: Expected,
  answer: { readonly clientData: Buffer; readonly data: AuthenticatorData },
): string {
  const { data } = answer;
  const client = reading(() => clientDataOf(answer.clientData));
  if (client.type !== type) {
    throw new PasskeyError(`The browser answered ${client.type}, not ${type}.`);
  }
  if (!origins.includes(client.origin) || client.crossOrigin) {
    throw new PasskeyError(`The passkey was used on ${client.origin}.`);
  }
  if (!challenges.isGenuine(client.challenge, purpose)) {
    throw new PasskeyError('The challenge is too old, or for something else.');
  }
  if (!data.domainHash.equals(sha256(domain))) {
    throw new PasskeyError(`The passkey is not for ${domain}.`);
  }
  if (!data.present || (userVerification === 'required' && !data.verified)) {
    throw new PasskeyError('The device did not check who is using it.');
  }
  return client.challenge;
}

async function spend(challenge: string, { timeout }: Policy): Promise<void> {
  const held = await inject(IDEMPOTENCY_STORE).claim(
    `passkey|${challenge}`,
    'spent',
    timeout,
  );
  if (held !== undefined) {
    throw new PasskeyError('The challenge was used before.');
  }
}

function isHandleOf(passkey: Passkey, handle: string): boolean {
  const expected = passkey.userHandle ?? userHandle(passkey.userId);
  return Buffer.from(handle, 'base64url').equals(
    Buffer.from(expected, 'base64url'),
  );
}

function isSigned(passkey: Passkey, data: Buffer, signature: Buffer): boolean {
  const key = storedKeyOf(passkey);
  const hash = key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  return verify(hash, data, key, signature);
}

function storedKeyOf({ id, publicKey }: Passkey): KeyObject {
  try {
    return publicKeyFrom(Buffer.from(publicKey, 'base64url'));
  } catch (error) {
    throw new Error(
      `The public key stored for the passkey ${id} could not be read: it has to be what register() returned, or another COSE key, in base64url.`,
      { cause: error },
    );
  }
}

function answerOf(credential: unknown): Answer {
  if (!isJsonObject(credential) || !isJsonObject(credential['response'])) {
    throw new PasskeyError('The passkey has no response.');
  }
  return {
    id: textOf(credential, 'id'),
    response: credential['response'],
  };
}

function registration(userId: string): Expected {
  return { type: 'webauthn.create', purpose: `register|${userId}` };
}

function userHandle(id: string): string {
  const bytes = Buffer.from(id);
  if (bytes.byteLength === 0 || bytes.byteLength > LONGEST_USER_ID) {
    throw new Error(
      `A passkey's user id has 1 to ${LONGEST_USER_ID} bytes, not ${bytes.byteLength}.`,
    );
  }
  return bytes.toString('base64url');
}

function descriptor({ id, transports }: KnownPasskey): Record<string, unknown> {
  return {
    type: 'public-key',
    id,
    ...(transports && transports.length > 0 ? { transports } : {}),
  };
}

function transportsOf({ transports }: Answer['response']): string[] {
  const named = Array.isArray(transports)
    ? transports.filter(
        (name): name is string =>
          typeof name === 'string' && TRANSPORT.test(name),
      )
    : [];
  return [...new Set(named)].slice(0, MOST_TRANSPORTS);
}
