import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import type { LogRecord } from '../logging/format.js';
import type { FinishedSpan } from '../tracing/tracing.js';

/** Sees what the application does, for tools that show it. */
export interface Recorder {
  /** Receives every log record that passes the level threshold, redacted. */
  readonly log: (record: LogRecord) => void;
  /** Receives every finished span, whether its trace is sampled or not. With it, spans are made without `provideTracing()` too. */
  readonly span?: (span: FinishedSpan) => void;
}

export const RECORDERS = new InjectionToken<(Recorder | undefined)[]>(
  'RECORDERS',
);

/**
 * Adds a recorder, unless `create` returns undefined. `create` runs in the injection context,
 * before the logger exists, so it can't inject one.
 *
 * ```ts
 * provideRecorder(() => (inject(ToolConfig).enabled ? inject(Tool) : undefined))
 * ```
 */
export function provideRecorder(create: () => Recorder | undefined): Provider {
  return provide(RECORDERS, { useFactory: create, multi: true });
}
