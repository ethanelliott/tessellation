import { defineConfig } from '../config/config-section.js';
import {
  duration,
  type Settings,
  settingsSchema,
} from '../config/settings-schema.js';

export { parseDuration } from '../config/settings-schema.js';

const shape = {
  /** Overrides `ApplicationOptions.shutdownTimeout`. */
  shutdownTimeout: duration(),
  /** Overrides `ApplicationOptions.shutdownDelay`. */
  shutdownDelay: duration(),
};

/** Settings under the `application` config section. */
export type ApplicationSettings = Settings<typeof shape>;

/** The `application` config section, registered by every application. */
export const ApplicationConfig = defineConfig(
  'application',
  settingsSchema(shape),
);
