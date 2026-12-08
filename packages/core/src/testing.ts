import {
  type Application,
  createApplication,
} from './lib/application/application.js';
import { provideConfigValues, TEST_MODE } from './lib/config/config-options.js';
import { provide } from './lib/di/provide.js';
import type { Provider } from './lib/di/provider.js';
import type { LogRecord } from './lib/logging/format.js';
import { LOG_SINK } from './lib/logging/logger.js';

export interface TestApplicationOptions {
  /** The application's providers, such as `appProviders()`. */
  providers: readonly Provider[];
  /** The whole configuration: no config files, profiles or environment are read. */
  config?: Record<string, unknown>;
}

/** A started application whose log records are kept in `logs`. */
export interface TestApplication extends Application {
  /** Every record logged since the application was created, oldest first. */
  readonly logs: LogRecord[];
}

/**
 * Creates and starts an application for a test, configured only by
 * `config`, keeping its log records instead of printing them. Packages add
 * their test defaults beneath `config`: HTTP serves in memory and opens no
 * port unless `config` sets `http.transport`. Stop the application after
 * the test, or declare it with `await using`.
 *
 * ```ts
 * await using app = await createTestApplication({
 *   providers: appProviders(),
 *   config: { postgres: { url } },
 * });
 * expect(app.logs).toContainEqual(expect.objectContaining({ level: 'info' }));
 * ```
 */
export async function createTestApplication(
  options: TestApplicationOptions,
): Promise<TestApplication> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      ...options.providers,
      provideConfigValues(options.config ?? {}),
      provide(TEST_MODE, { useValue: true }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
  await app.start();
  return Object.assign(app, { logs });
}
