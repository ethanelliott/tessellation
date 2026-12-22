import { errorMessage } from '../util/errors.js';

export interface OtlpKeyValue {
  readonly key: string;
  readonly value: Record<string, unknown>;
}

export interface OtlpTarget {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface OtlpBatchOptions<T> extends OtlpTarget {
  readonly payload: (items: T[]) => unknown;
  readonly batchSize?: number | undefined;
  readonly interval?: number | undefined;
  readonly maxQueue?: number | undefined;
  readonly failed: (reason: string, count: number) => void;
}

export class OtlpBatch<T> implements AsyncDisposable {
  private queue: T[] = [];
  private inFlight = 0;
  private dropped = 0;
  private readonly timer: NodeJS.Timeout;
  private sending: Promise<void> = Promise.resolve();

  constructor(private readonly options: OtlpBatchOptions<T>) {
    this.timer = setInterval(
      () => void this.flush(),
      options.interval ?? 5000,
    ).unref();
  }

  add(item: T): void {
    if (this.queue.length + this.inFlight >= (this.options.maxQueue ?? 4096)) {
      this.dropped += 1;
      return;
    }
    this.queue.push(item);
    if (this.queue.length >= (this.options.batchSize ?? 512)) {
      void this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.queue.length === 0) {
      return this.sending;
    }
    const batch = this.queue;
    this.queue = [];
    this.inFlight += batch.length;
    this.sending = this.sending.then(async () => this.send(batch));
    return this.sending;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }

  private async send(batch: T[]): Promise<void> {
    const failure = await postOtlp(this.options, () =>
      this.options.payload(batch),
    );
    this.inFlight -= batch.length;
    if (failure !== undefined) {
      this.options.failed(failure, batch.length);
    }
    if (this.dropped > 0) {
      const { dropped } = this;
      this.dropped = 0;
      this.options.failed('too many were waiting to be sent', dropped);
    }
  }
}

export async function postOtlp(
  target: OtlpTarget,
  payload: () => unknown,
): Promise<string | undefined> {
  try {
    const response = await fetch(target.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...target.headers },
      body: JSON.stringify(payload()),
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    return response.ok
      ? undefined
      : `the collector answered ${response.status}`;
  } catch (error) {
    return errorMessage(error);
  }
}

export function resource(attributes: Readonly<Record<string, string>>): {
  attributes: OtlpKeyValue[];
} {
  return { attributes: otlpAttributes(attributes) };
}

export function nanos(milliseconds: number): string {
  return (BigInt(Math.round(milliseconds * 1000)) * 1000n).toString();
}

export function otlpAttributes(
  values: Readonly<Record<string, unknown>>,
): OtlpKeyValue[] {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

function anyValue(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (typeof value === 'boolean') {
    return { boolValue: value };
  }
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value };
  }
  if (typeof value === 'bigint') {
    return { intValue: value.toString() };
  }
  return { stringValue: stringify(value) };
}

function stringify(value: unknown): string {
  try {
    return typeof value === 'function' || typeof value === 'symbol'
      ? typeof value
      : JSON.stringify(value);
  } catch (error) {
    return `[unserializable: ${errorMessage(error)}]`;
  }
}
