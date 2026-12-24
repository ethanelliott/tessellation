import type { Logger } from '@tessellation/core';

import type { HttpRequest } from './request.js';

interface RequestSample {
  readonly method: string;
  readonly route: string;
  readonly status: number;
  readonly seconds: number;
}

export type RequestObserver = (sample: RequestSample) => void;

export interface RecorderOptions {
  readonly logger: Logger;
  readonly accessLog: boolean;
  readonly observe?: RequestObserver | undefined;
}

export interface Finished {
  readonly route: string | undefined;
  readonly status: number;
  readonly started: number;
  readonly logged?: boolean | undefined;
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

  start(): number {
    return this.timed ? performance.now() : 0;
  }

  record(request: HttpRequest, finished: Finished): void {
    const { route, status, started, logged = true } = finished;
    this.observe?.({
      method: methodLabel(request.method),
      route: route ?? '(unmatched)',
      status,
      seconds: (performance.now() - started) / 1000,
    });
    if (this.accessLog && logged) {
      this.logger.info('Request', {
        method: request.method,
        path: request.path,
        route,
        status,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      });
    }
  }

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
