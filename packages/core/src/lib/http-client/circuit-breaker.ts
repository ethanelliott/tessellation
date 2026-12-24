import type { Logger } from '../logging/logger.js';
import type { Gauge } from '../metrics/metrics.js';
import { errorMessage } from '../util/errors.js';
import { circuitOpen } from './failures.js';
import { HttpClientError } from './http-client-error.js';
import type { PreparedRequest } from './options.js';

type State =
  | { readonly kind: 'closed'; readonly failures: number }
  | { readonly kind: 'open'; readonly until: number }
  | { readonly kind: 'half-open'; readonly probing: boolean };

type Outcome = 'failure' | 'neutral' | 'success';

export interface Admission {
  readonly probe: boolean;
}

interface BreakerOptions {
  readonly client: string;
  readonly failures: number;
  readonly resetAfter: number;
  readonly log: Logger;
  readonly gauge: Gauge | undefined;
}

/**
 * Counts failed attempts in a row. Past the limit it opens and refuses
 * requests for `resetAfter`, then lets one through to probe: success closes
 * it, failure opens it again.
 */
export class CircuitBreaker {
  private state: State = { kind: 'closed', failures: 0 };

  constructor(private readonly options: BreakerOptions) {
    options.gauge?.set(0, { client: options.client });
  }

  /** Whether requests are being refused, or held back while a probe is out. */
  get open(): boolean {
    return this.state.kind !== 'closed';
  }

  admit(request: PreparedRequest): Admission {
    this.refuseWhileOpen(request);
    if (this.state.kind === 'closed') {
      return { probe: false };
    }
    this.state = { kind: 'half-open', probing: true };
    return { probe: true };
  }

  refuseWhileOpen(request: PreparedRequest): void {
    const { state } = this;
    if (state.kind === 'open' && Date.now() < state.until) {
      throw circuitOpen(request, state.until - Date.now());
    }
    if (state.kind === 'half-open' && state.probing) {
      throw circuitOpen(request, undefined);
    }
  }

  succeeded(admission: Admission, value: unknown): void {
    if (value instanceof Response && value.status >= 500) {
      this.fail(admission, `answered ${String(value.status)}`);
    } else {
      this.close(admission);
    }
  }

  failed(admission: Admission, error: unknown): void {
    const outcome = outcomeOf(error);
    if (outcome === 'success') {
      this.close(admission);
    } else if (outcome === 'failure') {
      this.fail(admission, errorMessage(error));
    } else if (admission.probe) {
      this.state = { kind: 'half-open', probing: false };
    }
  }

  private close(admission: Admission): void {
    if (admission.probe) {
      this.state = { kind: 'closed', failures: 0 };
      this.options.gauge?.set(0, { client: this.options.client });
      this.options.log.info('Circuit closed', { client: this.options.client });
    } else if (this.state.kind === 'closed') {
      this.state = { kind: 'closed', failures: 0 };
    }
  }

  private fail(admission: Admission, error: string): void {
    const { state, options } = this;
    if (admission.probe) {
      this.trip('the probe failed', error);
      return;
    }
    if (state.kind !== 'closed') {
      return;
    }
    const failures = state.failures + 1;
    if (failures < options.failures) {
      this.state = { kind: 'closed', failures };
      return;
    }
    this.trip(`${String(failures)} failures in a row`, error);
  }

  private trip(reason: string, error: string): void {
    const { options } = this;
    this.state = { kind: 'open', until: Date.now() + options.resetAfter };
    options.gauge?.set(1, { client: options.client });
    options.log.warn('Circuit opened', {
      client: options.client,
      reason,
      resetAfterMs: options.resetAfter,
      error,
    });
  }
}

function outcomeOf(error: unknown): Outcome {
  if (!(error instanceof HttpClientError)) {
    return 'neutral';
  }
  if (error.kind === 'timeout' || error.kind === 'network') {
    return 'failure';
  }
  return error.status !== undefined && error.status >= 500
    ? 'failure'
    : 'success';
}
