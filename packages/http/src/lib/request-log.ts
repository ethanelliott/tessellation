import type { Logger } from '@tessellation/core';

import type { HttpRequest } from './request.js';

/** One handled request, for metrics. */
export interface RequestSample {
  /** The method, or `OTHER` for a method the engine does not know. */
  readonly method: string;
  /** The route pattern, `(unmatched)` or `(preflight)`. */
  readonly route: string;
  readonly status: number;
  readonly seconds: number;
}

export type RequestObserver = (sample: RequestSample) => void;

export interface RecorderOptions {
  readonly logger: Logger;
  readonly accessLog: boolean;
  readonly observe: RequestObserver | undefined;
}

/** How a request ended. */
export interface Finished {
  /** The matched route pattern. */
  readonly route: string | undefined;
  readonly status: number;
  /** When the request started, from `RequestRecorder.start`. */
  readonly started: number;
}

const KNOWN_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

/** Reports finished requests to metrics and the access log. */
export class RequestRecorder {
  private readonly logger: Logger;
  private readonly accessLog: boolean;
  private readonly observe: RequestObserver | undefined;
  private readonly timed: boolean;

  constructor(options: RecorderOptions) {
    this.logger = options.logger;
    this.accessLog = options.accessLog;
    this.observe = options.observe;
    this.timed = this.accessLog || this.observe !== undefined;
  }

  /** The time a request starts, when anything records durations. */
  start(): number {
    return this.timed ? performance.now() : 0;
  }

  record(request: HttpRequest, { route, status, started }: Finished): void {
    this.observe?.({
      method: methodLabel(request.method),
      route: route ?? '(unmatched)',
      status,
      seconds: (performance.now() - started) / 1000,
    });
    if (this.accessLog) {
      this.logger.info('Request', {
        method: request.method,
        path: request.path,
        route,
        status,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      });
    }
  }

  /** CORS preflights go to metrics only, not the access log. */
  recordPreflight(request: HttpRequest, { status, started }: Finished): void {
    this.observe?.({
      method: methodLabel(request.method),
      route: '(preflight)',
      status,
      seconds: (performance.now() - started) / 1000,
    });
  }
}

function methodLabel(method: string): string {
  return KNOWN_METHODS.has(method) ? method : 'OTHER';
}
