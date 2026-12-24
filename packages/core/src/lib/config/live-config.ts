import { inject, runInInjectionContext } from '../di/inject.js';
import { DestroyRef, Injector } from '../di/injector.js';
import type { ConfigSection } from './config-section.js';
import { ConfigService } from './config-service.js';

/**
 * A function that returns the section's newest value, for settings that may
 * change without a restart. Injecting the section gives the value it had on
 * start. Call it in an injection context, and what it returns anywhere.
 * Values change with `provideConfigReload()`.
 *
 * ```ts
 * class Uploads {
 *   private readonly config = liveConfig(UploadConfig);
 *   accepts = (size: number) => size <= this.config().maxSize;
 * }
 * ```
 */
export function liveConfig<T>(section: ConfigSection<T>): () => T {
  inject(section);
  const config = inject(ConfigService);
  inject(DestroyRef).onDestroy(config.follow(section, () => undefined));
  return () => config.section(section);
}

/**
 * Runs `listener` in the injection context with the new and the old value of
 * a section when it changes without a restart, until the injector is
 * destroyed or the returned function is called.
 *
 * ```ts
 * onConfigChange(PoolConfig, ({ size }) => pool.resize(size));
 * ```
 */
export function onConfigChange<T>(
  section: ConfigSection<T>,
  listener: (value: T, previous: T) => unknown,
): () => void {
  inject(section);
  const injector = inject(Injector);
  const stop = inject(ConfigService).follow(section, (value, previous) =>
    runInInjectionContext(injector, () => listener(value, previous)),
  );
  inject(DestroyRef).onDestroy(stop);
  return stop;
}
