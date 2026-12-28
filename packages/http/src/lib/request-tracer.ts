import {
  inject,
  type Span,
  Tracer,
  TracingConfig,
  type TracingSettings,
} from '@tessellation/core';
import { dropSpan, parseTraceparent } from '@tessellation/core/integration';

import type { HttpRequest } from './request.js';

export class RequestTracer {
  private readonly tracer = inject(Tracer);
  private readonly ignores = requestMatcher(
    inject(TracingConfig, { optional: true }),
  );

  run<R>(request: HttpRequest, handle: (span: Span | undefined) => R): R {
    if (!this.tracer.enabled) {
      return handle(undefined);
    }
    return this.tracer.span(
      request.method,
      (span) => {
        if (this.ignores(request)) {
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

function requestMatcher(
  settings: TracingSettings | undefined,
): (request: HttpRequest) => boolean {
  const ignoresPath = pathMatcher(settings?.ignore ?? []);
  const ignoresAgent = agentMatcher(settings?.ignoreUserAgents ?? []);
  return (request) => ignoresPath(request.path) || ignoresAgent(request);
}

function agentMatcher(
  parts: readonly string[],
): (request: HttpRequest) => boolean {
  if (parts.length === 0) {
    return () => false;
  }
  const wanted = parts.map((part) => part.toLowerCase());
  return (request) => {
    const agent = request.header('user-agent')?.toLowerCase();
    return agent !== undefined && wanted.some((part) => agent.includes(part));
  };
}

function pathMatcher(patterns: readonly string[]): (path: string) => boolean {
  const paths = new Set(patterns.filter((pattern) => !pattern.endsWith('*')));
  const prefixes = patterns
    .filter((pattern) => pattern.endsWith('*'))
    .map((pattern) => pattern.slice(0, -1));
  return (path) =>
    paths.has(path) || prefixes.some((prefix) => path.startsWith(prefix));
}
