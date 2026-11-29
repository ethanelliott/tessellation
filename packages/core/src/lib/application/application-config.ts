import { defineConfig } from '../config/config-section.js';
import { isPlainObject } from '../config/loader.js';
import type {
  StandardSchemaIssue,
  StandardSchemaV1,
} from '../config/standard-schema.js';

/** Settings under the `application` config section. */
export interface ApplicationSettings {
  /** Overrides `ApplicationOptions.shutdownTimeout`. */
  shutdownTimeout?: number;
  /** Overrides `ApplicationOptions.shutdownDelay`. */
  shutdownDelay?: number;
}

const DURATION_KEYS = ['shutdownTimeout', 'shutdownDelay'] as const;
const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 };

/**
 * Parses a duration in milliseconds: a non-negative number, or a string such
 * as `"5000"`, `"500ms"`, `"5s"` or `"1m"`.
 */
export function parseDuration(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/.exec(value);
    if (match !== null) {
      return Number(match[1]) * (UNITS[match[2] ?? 'ms'] as number);
    }
  }

  return undefined;
}

// Core has no schema library, so this section's schema is written by hand.
const applicationSchema: StandardSchemaV1<unknown, ApplicationSettings> = {
  '~standard': {
    version: 1,
    vendor: 'tessellation',
    validate(value) {
      if (value === undefined || value === null) {
        return { value: {} };
      }
      if (!isPlainObject(value)) {
        return { issues: [{ message: 'Expected a mapping.' }] };
      }

      const issues: StandardSchemaIssue[] = [];
      const settings: ApplicationSettings = {};

      for (const [key, raw] of Object.entries(value)) {
        if (!(DURATION_KEYS as readonly string[]).includes(key)) {
          issues.push({ message: 'Unknown key.', path: [key] });
          continue;
        }
        const duration = parseDuration(raw);
        if (duration === undefined) {
          issues.push({
            message: 'Expected a duration such as 5000, "500ms", "5s" or "1m".',
            path: [key],
          });
          continue;
        }
        settings[key as (typeof DURATION_KEYS)[number]] = duration;
      }

      return issues.length > 0 ? { issues } : { value: settings };
    },
  },
};

/** The `application` config section, registered by every application. */
export const ApplicationConfig = defineConfig('application', applicationSchema);
