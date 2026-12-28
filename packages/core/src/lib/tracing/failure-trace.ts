import { AsyncContext } from '../context/async-context.js';
import type { FinishedSpan, SpanContext } from './tracing.js';

const MAX_HELD_SPANS = 1000;

class FailureTrace {
  private root: string | undefined;
  private held: FinishedSpan[] | undefined;

  begin(span: SpanContext, sampled: boolean): void {
    if (this.root === undefined) {
      this.root = span.spanId;
      this.held = sampled ? [] : undefined;
    }
  }

  end(span: FinishedSpan): readonly FinishedSpan[] {
    const { held } = this;
    if (held === undefined) {
      return [];
    }
    if (held.length === MAX_HELD_SPANS) {
      held.shift();
    }
    held.push({ ...span, sampled: true });
    if (span.spanId !== this.root) {
      return [];
    }
    this.held = undefined;
    return span.status === 'error' ? held : [];
  }
}

export const CurrentFailureTrace = new AsyncContext<FailureTrace>(
  'failure trace',
);

export function tracedOnFailure<R>(fn: () => R): R {
  return CurrentFailureTrace.run(new FailureTrace(), fn);
}
