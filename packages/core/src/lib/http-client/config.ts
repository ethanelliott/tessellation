import { defineConfig } from '../config/config-section.js';
import {
  boolean,
  duration,
  integer,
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
  baseUrl: string(/^https?:\/\/\S+$/, 'an http:// or https:// URL'),
  timeout: duration(),
  retries: integer(0, 10),
  retryDelay: duration(),
  maxRetryDelay: duration(),
  headers: record(string()),
  circuitBreaker: nested({
    enabled: boolean(),
    failures: integer(1, 1000),
    resetAfter: duration(),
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
 * the options passed to `defineHttpClient()`. Registered by
 * `provideHttpClients()`.
 */
export const HttpClientsConfig = defineConfig('httpClients', clientsSchema);
