import { parseDuration } from '../config/settings-schema.js';
import type { JobDefinition } from './jobs.js';

const DURATION_WITH_UNIT = /^\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*$/;

/** A job's timeout in milliseconds, or undefined for none. */
export function timeoutFor(job: JobDefinition): number | undefined {
  if (job.timeout === undefined) {
    return undefined;
  }
  const timeout = parseDuration(job.timeout);
  if (timeout === undefined || timeout === 0) {
    throw new Error(
      `Job "${job.name}" has an invalid timeout ${JSON.stringify(job.timeout)}: use milliseconds or a duration such as "5m".`,
    );
  }
  return timeout;
}

/** Aborts `controller` after `timeout` milliseconds, if there is a timeout. */
export function abortAfter(
  controller: AbortController,
  timeout: number | undefined,
): NodeJS.Timeout | undefined {
  if (timeout === undefined) {
    return undefined;
  }
  return setTimeout(() => {
    controller.abort(new DOMException('The job timed out.', 'TimeoutError'));
  }, timeout);
}

/** The interval of an `{ every }` schedule or a duration such as `'5m'`, or undefined for a cron expression. */
export function intervalOf(
  source: JobDefinition['schedule'],
): number | undefined {
  if (typeof source === 'object') {
    return parseDuration(source.every);
  }
  return DURATION_WITH_UNIT.test(source) ? parseDuration(source) : undefined;
}
