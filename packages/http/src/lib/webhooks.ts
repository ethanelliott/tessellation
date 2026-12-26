import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { settings } from '@tessellation/core';

import { annotate } from './annotate.js';
import { VERIFIES_SENDER } from './auth/provide-auth.js';
import { documentErrors } from './documented-errors.js';
import { unauthorized } from './errors.js';
import { errorReply } from './problem-details.js';
import type { HttpRequest } from './request.js';
import type { Middleware } from './routes.js';

/** Who signed a webhook, which decides the headers and format to check. */
export type WebhookScheme = 'standard' | 'github' | 'slack' | 'stripe';

export interface VerifyWebhookOptions {
  /** The secret shared with the sender, or several while changing it. */
  secret: string | readonly string[];
  /** Defaults to `standard`, as https://www.standardwebhooks.com describes and `signWebhook()` sends. */
  scheme?: WebhookScheme;
  /** How far from now the signed time may be. Defaults to `5m`. GitHub signs no time. */
  tolerance?: settings.Duration;
}

export interface SignWebhookOptions {
  /** The receiver's secret from `createWebhookSecret()`, or several while changing it. */
  secret: string | readonly string[];
  /** Names the event, the same for each delivery of it. Defaults to a random one. */
  id?: string;
}

interface Signed {
  readonly timestamp?: string | undefined;
  readonly prefix: string;
  readonly signatures: readonly Buffer[];
}

const SECRET_PREFIX = 'whsec_';
const SECRET_BYTES = 32;
const LEAST_SECRET_BYTES = 24;
const HEX_DIGEST = /^[\da-f]{64}$/i;
const SECONDS = /^\d{1,12}$/;

const SCHEMES: Record<WebhookScheme, (request: HttpRequest) => Signed> = {
  standard: (request) => {
    const id = request.header('webhook-id') ?? '';
    const timestamp = request.header('webhook-timestamp') ?? '';
    return {
      timestamp,
      prefix: `${id}.${timestamp}.`,
      signatures: listed(request.header('webhook-signature'), ' ', 'v1,').map(
        (value) => Buffer.from(value, 'base64'),
      ),
    };
  },
  github: (request) => ({
    prefix: '',
    signatures: hex(
      listed(request.header('x-hub-signature-256'), ',', 'sha256='),
    ),
  }),
  slack: (request) => {
    const timestamp = request.header('x-slack-request-timestamp') ?? '';
    return {
      timestamp,
      prefix: `v0:${timestamp}:`,
      signatures: hex(listed(request.header('x-slack-signature'), ',', 'v0=')),
    };
  },
  stripe: (request) => {
    const header = request.header('stripe-signature');
    const timestamp = listed(header, ',', 't=').at(0) ?? '';
    return {
      timestamp,
      prefix: `${timestamp}.`,
      signatures: hex(listed(header, ',', 'v1=')),
    };
  },
};

/**
 * Lets through only webhooks their sender signed with `secret`, answering 401
 * to others and to ones signed longer ago than `tolerance`.
 *
 * ```ts
 * r.post('/webhooks/stripe', {
 *   middleware: [verifyWebhook({ scheme: 'stripe', secret })],
 *   body: StripeEvent,
 *   handler: ({ body }) => { ... },
 * });
 * ```
 */
export function verifyWebhook(options: VerifyWebhookOptions): Middleware {
  const { scheme = 'standard' } = options;
  const keys = keysOf(options.secret, scheme === 'standard', 'verifyWebhook()');
  const tolerance = settings.toMilliseconds(
    options.tolerance ?? '5m',
    'verifyWebhook() tolerance',
  );
  const read = SCHEMES[scheme];

  const verify = annotate(
    async ({ request }, next) => {
      const signed = read(request);
      if (!isRecent(signed, tolerance)) {
        return refuse('The webhook was signed too long ago, or for later.');
      }
      const body = await request.body();
      const genuine = keys.some((key) => {
        const expected = signatureOf(key, signed.prefix, body);
        return signed.signatures.some(
          (signature) =>
            signature.byteLength === expected.byteLength &&
            timingSafeEqual(signature, expected),
        );
      });
      return genuine
        ? next()
        : refuse('The webhook is not signed by its sender.');
    },
    { [VERIFIES_SENDER]: true },
  );
  return documentErrors(verify, {
    401: 'The webhook is not signed, or was signed too long ago.',
  });
}

/**
 * The headers that prove a webhook comes from you, by the Standard Webhooks
 * specification. Sign the exact bytes to send, afresh for each attempt, with
 * the same `id`.
 *
 * ```ts
 * const body = JSON.stringify({ type: 'order.paid', data: order });
 * await fetch(endpoint.url, {
 *   method: 'POST',
 *   headers: {
 *     'content-type': 'application/json',
 *     ...signWebhook(body, { secret: endpoint.secret, id: event.id }),
 *   },
 *   body,
 * });
 * ```
 */
export function signWebhook(
  body: string | Uint8Array,
  options: SignWebhookOptions,
): Record<'webhook-id' | 'webhook-timestamp' | 'webhook-signature', string> {
  const id = options.id ?? `msg_${randomBytes(18).toString('base64url')}`;
  if (!/^[\x21-\x2d\x2f-\x7e]+$/.test(id)) {
    throw new TypeError(
      `A webhook id is visible characters without a full stop, not ${JSON.stringify(id)}.`,
    );
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signatures = keysOf(options.secret, true, 'signWebhook()').map(
    (key) =>
      `v1,${signatureOf(key, `${id}.${timestamp}.`, body).toString('base64')}`,
  );
  return {
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': signatures.join(' '),
  };
}

/** A new secret to share with one receiver of your webhooks: `whsec_…`. */
export function createWebhookSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(SECRET_BYTES).toString('base64')}`;
}

function listed(
  header: string | undefined,
  separator: string,
  prefix: string,
): string[] {
  return (header ?? '')
    .split(separator)
    .map((item) => item.trim())
    .filter((item) => item.startsWith(prefix))
    .map((item) => item.slice(prefix.length));
}

function hex(values: readonly string[]): Buffer[] {
  return values
    .filter((value) => HEX_DIGEST.test(value))
    .map((value) => Buffer.from(value, 'hex'));
}

function isRecent({ timestamp }: Signed, tolerance: number): boolean {
  return (
    timestamp === undefined ||
    (SECONDS.test(timestamp) &&
      Math.abs(Date.now() - Number(timestamp) * 1000) <= tolerance)
  );
}

function signatureOf(
  key: Buffer,
  prefix: string,
  body: string | Uint8Array,
): Buffer {
  return createHmac('sha256', key).update(prefix).update(body).digest();
}

function keysOf(
  secret: string | readonly string[],
  standard: boolean,
  caller: string,
): Buffer[] {
  const secrets = typeof secret === 'string' ? [secret] : secret;
  if (secrets.length === 0 || secrets.includes('')) {
    throw new Error(`${caller} needs a secret.`);
  }
  return secrets.map((item) =>
    standard ? standardKey(item, caller) : Buffer.from(item),
  );
}

function standardKey(secret: string, caller: string): Buffer {
  const key = Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64');
  if (
    !secret.startsWith(SECRET_PREFIX) ||
    key.byteLength < LEAST_SECRET_BYTES
  ) {
    throw new Error(
      `${caller} needs a secret such as createWebhookSecret() makes: ${SECRET_PREFIX} and at least ${LEAST_SECRET_BYTES} bytes as base64.`,
    );
  }
  return key;
}

function refuse(detail: string): ReturnType<typeof errorReply> {
  return errorReply(
    unauthorized(detail, { code: 'invalid_webhook_signature' }),
  );
}
