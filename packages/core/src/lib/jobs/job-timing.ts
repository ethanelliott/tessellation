import { parseDuration } from '../config/settings-schema.js';
import type { JobDefinition } from './jobs.js';

const DURATION_WITH_UNIT = /^\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*$/;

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

export function intervalOf(
  source: JobDefinition['schedule'],
): number | undefined {
  if (typeof source === 'object') {
    return parseDuration(source.every);
  }
  return DURATION_WITH_UNIT.test(source) ? parseDuration(source) : undefined;
}
