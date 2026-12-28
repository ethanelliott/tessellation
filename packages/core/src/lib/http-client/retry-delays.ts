import { backoff } from '../util/timing.js';
import { durationOption } from './duration-option.js';
import type { HttpClientError } from './http-client-error.js';
import type { HttpClientOptions } from './options.js';

type RetryDelayOptions = Pick<
  HttpClientOptions,
  'retryDelay' | 'maxRetryDelay' | 'rateLimitDelay'
>;

export class RetryDelays {
  private readonly base: number;
  private readonly longest: number;
  private readonly rateLimit: number | undefined;

  constructor(options: RetryDelayOptions) {
    this.base = durationOption(options.retryDelay, 'retryDelay') ?? 200;
    this.longest =
      durationOption(options.maxRetryDelay, 'maxRetryDelay') ?? 10_000;
    this.rateLimit = durationOption(options.rateLimitDelay, 'rateLimitDelay');
  }

  after(error: HttpClientError, attempt: number): number | undefined {
    if (!error.retryable) {
      return undefined;
    }
    if (error.retryAfter !== undefined) {
      return error.retryAfter <= this.longest ? error.retryAfter : undefined;
    }
    if (error.status === 429 && this.rateLimit !== undefined) {
      return this.rateLimit;
    }
    return backoff(attempt, this.base, this.longest);
  }
}
