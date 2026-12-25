import { type Duration, toMilliseconds } from '../config/settings-schema.js';

export function durationOption(
  value: Duration | undefined,
  name: string,
): number | undefined {
  return value === undefined ? undefined : toMilliseconds(value, name);
}
