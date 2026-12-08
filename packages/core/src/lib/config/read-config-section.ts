import { Injector } from '../di/injector.js';
import { type ConfigOptions, provideConfigOptions } from './config-options.js';
import type { ConfigSection } from './config-section.js';
import { ConfigService } from './config-service.js';

/**
 * Reads one section from the config files, profiles and environment the
 * application would read, without creating one. For command-line tools that
 * share an application's config. Throws a `ConfigError` if it is invalid.
 */
export function readConfigSection<T>(
  section: ConfigSection<T>,
  options: ConfigOptions = {},
): T {
  const injector = Injector.create({
    providers: [provideConfigOptions(options)],
    name: 'config',
  });
  return injector.get(ConfigService).section(section);
}
