import { defineConfig } from '../config/config-section.js';
import { duration, type Settings, string } from '../config/settings-schema.js';

const shape = {
  /** The service's name: `service.name` in everything exported over OTLP. */
  name: string(/^[^\s${}]+$/, 'a name without spaces, "$", "{" or "}"').default(
    'app',
  ),
  /** How long stop hooks and disposal may take before `stop()` rejects with `ShutdownTimeoutError`; 0 waits forever. */
  shutdownTimeout: duration().default('10s'),
  /** How long to wait between no longer being ready and running stop hooks, so load balancers stop sending traffic. */
  shutdownDelay: duration().default(0),
};

/** Settings under the `application` config section. */
export type ApplicationSettings = Settings<typeof shape>;

/** The `application` config section, registered by every application. */
export const ApplicationConfig = defineConfig('application', shape);
