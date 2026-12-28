import { defineConfig } from '../config/config-section.js';
import { integer } from '../config/numeric-settings.js';
import {
  boolean,
  duration,
  nested,
  record,
  type Settings,
  string,
} from '../config/settings-schema.js';
import type {
  StandardSchemaIssue,
  StandardSchemaV1,
} from '../config/standard-schema.js';

const clientShape = {
  /** Relative paths are resolved against it. */
  baseUrl: string(/^https?:\/\/\S+$/, 'an http:// or https:// URL'),
  /** Time allowed for each attempt. Defaults to 10s. */
  timeout: duration(),
  /** Times to retry a failed idempotent request. Defaults to 2. */
  retries: integer(0, 10),
  /** Base of the exponential backoff between retries. Defaults to 200ms. */
  retryDelay: duration(),
  /** Longest wait before a retry. Defaults to 10s. */
  maxRetryDelay: duration(),
  /** Wait before each retry of a 429 that has no `Retry-After`. `maxRetryDelay` does not limit it. Defaults to the exponential backoff. */
  rateLimitDelay: duration(),
  /** Headers sent with every request, over those given in code. */
  headers: record(string()),
  circuitBreaker: nested({
    /** Set false to turn the breaker off. The breaker is on once it is configured here or in code. */
    enabled: boolean(),
    /** Failed attempts in a row that open the circuit. Defaults to 5. */
    failures: integer(1, 1000),
    /** How long the circuit stays open before a request probes the service. Defaults to 30s. */
    resetAfter: duration(),
  }),
  concurrency: nested({
    /** Requests out at once, in each process. No limit unless set here or in code. */
    max: integer(1, 100_000),
    /** Requests that may wait before more fail at once. Defaults to 1000. */
    queue: integer(0, 10_000_000),
    /** How long a request waits before it fails. Defaults to 30s. */
    queueTimeout: duration(),
  }),
};

/** Settings for one client, under `httpClients.<name>`. */
export type HttpClientSettings = Settings<typeof clientShape>;

const parseClients = record(nested(clientShape));

const clientsSchema: StandardSchemaV1<
  unknown,
  Record<string, HttpClientSettings>
> = {
  '~standard': {
    version: 1,
    vendor: 'tessellation',
    validate: (value) => {
      if (value === undefined || value === null) {
        return { value: {} };
      }
      const issues: StandardSchemaIssue[] = [];
      const clients = parseClients(value, [], issues);
      return clients === undefined ? { issues } : { value: clients };
    },
  },
};

/**
 * The `httpClients` config section: settings by client name, which override
 * the options passed to `provideHttpClient()`.
 */
export const HttpClientsConfig = defineConfig('httpClients', clientsSchema, {
  registeredBy: 'provideHttpClient()',
});
