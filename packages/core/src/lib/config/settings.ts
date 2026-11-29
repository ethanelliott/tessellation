/**
 * Schema helpers for config sections, for modules that do not use a schema
 * library. Every key is optional, unknown keys are rejected, and values from
 * placeholders (which are strings) are converted where it makes sense.
 *
 * ```ts
 * export const CacheConfig = defineConfig('cache', settings.schema({
 *   ttl: settings.duration(),
 *   maxSize: settings.size(),
 *   redis: settings.nested({ host: settings.string(), port: settings.integer(1, 65_535) }),
 * }));
 * ```
 */
export {
  boolean,
  duration,
  type FieldParser,
  integer,
  list,
  nested,
  oneOf,
  parseDuration,
  parseSize,
  record,
  type Settings,
  settingsSchema as schema,
  size,
  string,
} from './settings-schema.js';
