import { inject, type Span, Tracer, TracingConfig } from '@tessellation/core';
import { dropSpan, parseTraceparent } from '@tessellation/core/integration';

import type { HttpRequest } from './request.js';

export class RequestTracer {
  private readonly tracer = inject(Tracer);
  private readonly ignores = pathMatcher(
    inject(TracingConfig, { optional: true })?.ignore ?? [],
  );

  run<R>(request: HttpRequest, handle: (span: Span | undefined) => R): R {
    if (!this.tracer.enabled) {
      return handle(undefined);
    }
    return this.tracer.span(
      request.method,
      (span) => {
        if (this.ignores(request.path)) {
          dropSpan(span);
        }
        return handle(span);
      },
      {
        kind: 'server',
        parent: parseTraceparent(request.headers['traceparent']),
        attributes: {
          'http.request.method': request.method,
          'url.path': request.path,
        },
      },
    );
  }
}

function pathMatcher(patterns: readonly string[]): (path: string) => boolean {
  const paths = new Set(patterns.filter((pattern) => !pattern.endsWith('*')));
  const prefixes = patterns
    .filter((pattern) => pattern.endsWith('*'))
    .map((pattern) => pattern.slice(0, -1));
  return (path) =>
    paths.has(path) || prefixes.some((prefix) => path.startsWith(prefix));
}
