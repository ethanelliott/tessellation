import {
  type ConfigValues,
  type Counter,
  currentSignal,
  defineConfig,
  inject,
  InjectionToken,
  MetricsRegistry,
  onStart,
  provide,
  provideConfig,
  type Provider,
  publicFetch,
  settings,
  Tracer,
} from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import { encryptPush, LONGEST_MESSAGE, type PushKeys } from './encrypt-push.js';
import { Vapid } from './vapid.js';

const shape = {
  /** The key browsers subscribe with, from `createPushKeys()`. */
  publicKey: settings.string(/^[\w-]{87}$/, 'a key from createPushKeys()'),
  /** The key that signs messages, from `createPushKeys()`. */
  privateKey: settings.secret(/^[\w-]{43}$/, 'a key from createPushKeys()'),
  /** How a push service can reach you about problems, such as `mailto:ops@shop.example`. */
  subject: settings.string(
    /^(mailto:\S+@\S+|https:\/\/\S+)$/,
    'a mailto: or https:// URL',
  ),
  /** How long a push service may take to accept a message. */
  timeout: settings.duration().default('15s'),
};

/** Settings under the `webPush` config section. */
export type WebPushSettings = settings.Settings<typeof shape>;

/** The `webPush` config section. Overrides the settings passed to `provideWebPush()`. */
export const WebPushConfig = defineConfig('webPush', shape, {
  registeredBy: 'provideWebPush()',
});

/** Where to reach one browser: what `PushSubscription.toJSON()` gives there. */
export interface PushTarget {
  readonly endpoint: string;
  readonly keys: PushKeys;
}

export interface PushOptions {
  /** How long the push service keeps the message for a device that is off. Defaults to `28d`; 0 delivers it now or never. */
  ttl?: settings.Duration;
  /** Whether to wake a phone that saves its battery. Defaults to `normal`. */
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  /** Replaces a message with the same topic that was not delivered yet. Up to 32 letters, digits, `-` and `_`. */
  topic?: string;
  signal?: AbortSignal;
}

/** A message the push service did not take. */
export class PushError extends Error {
  override readonly name = 'PushError';
  /** The status the push service answered with, or undefined if it did not. */
  readonly status: number | undefined;

  constructor(
    message: string,
    options: { readonly status?: number; readonly cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.status = options.status;
  }

  /** Whether the user unsubscribed, so that the subscription can be deleted. */
  get gone(): boolean {
    return this.status === 404 || this.status === 410;
  }
}

const PUSH_FETCH = new InjectionToken<typeof fetch>('PUSH_FETCH', {
  factory: () => publicFetch(),
});

const LONGEST_TTL = 2_419_200;

/**
 * Sends notifications to browsers, also while the site is closed.
 *
 * ```ts
 * await inject(WebPush).send(subscription, { title: 'Your order is on its way' });
 * ```
 */
export class WebPush {
  private readonly settings = inject(WebPushConfig);
  private readonly fetch = inject(PUSH_FETCH);
  private readonly tracer = inject(Tracer);
  private readonly sent: Counter = inject(MetricsRegistry).counter(
    'web_push_messages_total',
    'Messages handed to push services, by outcome.',
    { labels: ['outcome'] },
  );
  private readonly vapid = new Vapid({
    publicKey: required(this.settings.publicKey, 'publicKey'),
    privateKey: required(this.settings.privateKey?.reveal(), 'privateKey'),
    subject: required(this.settings.subject, 'subject'),
  });

  /** The key to subscribe with in the browser, as `applicationServerKey`. */
  get publicKey(): string {
    return required(this.settings.publicKey, 'publicKey');
  }

  /**
   * Sends `data` as JSON, encrypted for the browser, to its service worker.
   * Throws a `PushError` unless the push service took it. Send in a job, which
   * tries again, and delete the subscription when the error is `gone`.
   */
  async send(
    target: PushTarget,
    data: unknown,
    options: PushOptions = {},
  ): Promise<void> {
    await this.tracer.span('web push send', () =>
      this.counted(() => this.post(target, data, options)),
    );
  }

  private async counted(work: () => Promise<void>): Promise<void> {
    let outcome = 'failure';
    try {
      await work();
      outcome = 'success';
    } catch (error) {
      if (error instanceof PushError && error.gone) {
        outcome = 'gone';
      }
      throw error;
    } finally {
      this.sent.inc({ outcome });
    }
  }

  private async post(
    { endpoint, keys }: PushTarget,
    data: unknown,
    options: PushOptions,
  ): Promise<void> {
    const text = Buffer.from(JSON.stringify(data));
    if (text.length > LONGEST_MESSAGE) {
      throw new RangeError(
        `A push message can have ${LONGEST_MESSAGE} bytes at most, not ${text.length}.`,
      );
    }
    const response = await this.answered(
      endpoint,
      currentSignal(options.signal),
      {
        method: 'POST',
        redirect: 'manual',
        headers: {
          authorization: this.vapid.authorization(endpoint),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ...headersOf(options),
        },
        body: new Uint8Array(encryptPush(text, keys)),
      },
    );
    await response.body?.cancel();
    if (!response.ok) {
      throw new PushError(
        `${new URL(endpoint).host} answered ${response.status}.`,
        { status: response.status },
      );
    }
  }

  private async answered(
    endpoint: string,
    signal: AbortSignal | undefined,
    init: RequestInit,
  ): Promise<Response> {
    const limit = AbortSignal.timeout(this.settings.timeout);
    try {
      return await this.fetch(endpoint, {
        ...init,
        signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      });
    } catch (error) {
      signal?.throwIfAborted();
      const { host } = new URL(endpoint);
      throw new PushError(
        limit.aborted
          ? `${host} did not answer in time.`
          : `${host} could not be reached.`,
        { cause: error },
      );
    }
  }
}

dependsOn(WebPush, WebPushConfig);

function headersOf({
  ttl = '28d',
  urgency = 'normal',
  topic,
}: PushOptions): Record<string, string> {
  if (topic !== undefined && !/^[\w-]{1,32}$/.test(topic)) {
    throw new TypeError(
      `A push topic has up to 32 letters, digits, "-" and "_", unlike ${JSON.stringify(topic)}.`,
    );
  }
  const seconds = settings.toMilliseconds(ttl, 'WebPush.send() ttl') / 1000;
  return {
    ttl: String(Math.min(Math.ceil(seconds), LONGEST_TTL)),
    urgency,
    ...(topic === undefined ? {} : { topic }),
  };
}

function required(value: string | undefined, name: string): string {
  if (value === undefined) {
    throw new Error(
      `webPush.${name} is not set. Make keys once with createPushKeys().`,
    );
  }
  return value;
}

/** Options of `provideWebPush()`. */
export interface WebPushOptions {
  /** What to send with. Defaults to a `publicFetch()`, which refuses endpoints in private networks. */
  fetch?: typeof fetch;
}

/**
 * Provides `WebPush`, checking its keys on start.
 *
 * ```ts
 * provideWebPush({ subject: 'mailto:ops@shop.example' })
 * ```
 */
export function provideWebPush(
  values?: ConfigValues<typeof WebPushConfig>,
  { fetch: send }: WebPushOptions = {},
): Provider[] {
  return [
    provideConfig(WebPushConfig, values),
    WebPush,
    onStart(() => {
      inject(WebPush);
      return undefined;
    }),
    ...(send === undefined ? [] : [provide(PUSH_FETCH, { useValue: send })]),
  ];
}
