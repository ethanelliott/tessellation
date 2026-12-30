import { currentSignal, publicFetch, settings } from '@tessellation/core';

import { signWebhook } from './webhooks.js';

/** Where a receiver wants its webhooks. */
export interface WebhookEndpoint {
  readonly url: string;
  /** The receiver's secret from `createWebhookSecret()`, or several while changing it. */
  readonly secret: string | readonly string[];
}

/** Something that happened, to tell others. */
export interface WebhookEvent {
  /** The same for every delivery of this event, so that a receiver can tell that it had it. */
  readonly id: string;
  /** What happened, such as `order.paid`. */
  readonly type: string;
  readonly data: unknown;
  /** When it happened. Defaults to now. */
  readonly timestamp?: Date;
}

/** Options of `sendWebhook()`. */
export interface SendWebhookOptions {
  /** How long the receiver may take. Defaults to 15s. */
  timeout?: settings.Duration;
  signal?: AbortSignal;
  /** What to send with. Defaults to a `publicFetch()`, which refuses URLs in private networks. */
  fetch?: typeof fetch;
}

/** A webhook that wasn't delivered. */
export class WebhookDeliveryError extends Error {
  override readonly name = 'WebhookDeliveryError';
  /** The status the receiver answered with, or undefined if it didn't. */
  readonly status: number | undefined;

  constructor(
    message: string,
    options: { readonly status?: number; readonly cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.status = options.status;
  }

  /** Whether the receiver answered 410, which asks to send it no more. */
  get gone(): boolean {
    return this.status === 410;
  }
}

const defaultFetch = publicFetch();

/**
 * Sends an event to a receiver, signed as https://www.standardwebhooks.com
 * describes and `verifyWebhook()` checks. Throws a `WebhookDeliveryError`
 * unless it answers with a 2xx status. Call it in a job, which tries again.
 *
 * ```ts
 * run: ({ data }) => sendWebhook(endpoint, { id: data.eventId, type: 'order.paid', data: order })
 * ```
 */
export async function sendWebhook(
  endpoint: WebhookEndpoint,
  event: WebhookEvent,
  options: SendWebhookOptions = {},
): Promise<void> {
  const { id, type, data, timestamp = new Date() } = event;
  const body = JSON.stringify({ type, timestamp, data });
  const response = await post(endpoint.url, options, {
    headers: {
      'content-type': 'application/json',
      ...signWebhook(body, { secret: endpoint.secret, id }),
    },
    body,
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new WebhookDeliveryError(
      `${endpoint.url} answered ${response.status}.`,
      { status: response.status },
    );
  }
}

async function post(
  url: string,
  {
    timeout = '15s',
    signal: own,
    fetch: send = defaultFetch,
  }: SendWebhookOptions,
  init: RequestInit,
): Promise<Response> {
  const signal = currentSignal(own);
  const limit = AbortSignal.timeout(
    settings.toMilliseconds(timeout, 'sendWebhook() timeout'),
  );
  try {
    return await send(url, {
      ...init,
      method: 'POST',
      redirect: 'manual',
      signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw new WebhookDeliveryError(
      limit.aborted
        ? `${url} didn't answer in time.`
        : `${url} could not be reached.`,
      { cause: error },
    );
  }
}
