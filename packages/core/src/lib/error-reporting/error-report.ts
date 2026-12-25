import type { LogRecord } from '../logging/format.js';

/** Something that went wrong, to tell a person about. */
export interface ErrorReport {
  /** 32 lower-case hex characters. */
  readonly id: string;
  /** What was logged. Its `fields` are redacted, and hold what was thrown under `err`. */
  readonly record: LogRecord;
  /** What was logged before it in the same request or job, oldest first. */
  readonly before: readonly LogRecord[];
  readonly environment: string;
  /** The version running, if set. */
  readonly release: string | undefined;
}
