import { isDeepStrictEqual } from 'node:util';

import { type ConfigReload, ConfigService } from '../config/config-service.js';
import { onConfigChange } from '../config/live-config.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { LogLevels } from '../logging/log-levels.js';
import { Logger } from '../logging/logger.js';
import { LoggingConfig } from '../logging/logging-config.js';
import { errorMessage } from '../util/errors.js';
import { onStart } from './hooks.js';

/** Options of `provideConfigReload()`. */
export interface ConfigReloadOptions {
  /** How often to look for changes. Defaults to `10s`. */
  every?: Duration;
}

/**
 * Applies changes to the config files, and to the files that placeholders
 * read, while the application runs. It looks for them regularly, which also
 * finds changes in mounted volumes. A change that is not valid is logged, and
 * the application goes on with the configuration it has.
 *
 * `logging.level` and `logging.levels` apply at once, as does what your code
 * reads with `liveConfig()` or follows with `onConfigChange()`. Other
 * settings need a restart, which the log says.
 *
 * ```ts
 * providers: [provideConfigReload(), provideHttp()]
 * ```
 */
export function provideConfigReload({
  every = '10s',
}: ConfigReloadOptions = {}): Provider[] {
  const interval = toMilliseconds(every, 'provideConfigReload() every');
  if (!(interval > 0 && interval < 2 ** 31)) {
    throw new RangeError(
      `provideConfigReload() needs an interval above 0, not ${every}.`,
    );
  }
  return [
    onStart(() => {
      followLogLevels();
      const check = checker();
      const timer = setInterval(() => void check(), interval);
      timer.unref();
      return () => {
        clearInterval(timer);
      };
    }),
  ];
}

function followLogLevels(): void {
  const log = inject(Logger).child('config');
  const levels = inject(LogLevels);
  onConfigChange(LoggingConfig, (settings, previous) => {
    levels.update(settings);
    const { level, levels: byName } = settings;
    if (!isDeepStrictEqual(settings, { ...previous, level, levels: byName })) {
      log.warn('Changes to logging other than its levels need a restart');
    }
  });
}

function checker(): () => Promise<void> {
  const config = inject(ConfigService);
  const log = inject(Logger).child('config');
  let running = false;
  let lastProblem: string | undefined;
  return async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      report(log, await config.reload());
      lastProblem = undefined;
    } catch (error) {
      const problem = errorMessage(error);
      if (problem !== lastProblem) {
        log.error('Could not apply the changed configuration', { err: error });
      }
      lastProblem = problem;
    } finally {
      running = false;
    }
  };
}

function report(log: Logger, { applied, needRestart }: ConfigReload): void {
  if (applied.length > 0) {
    log.info('Applied the changed configuration', { sections: applied });
  }
  if (needRestart.length > 0) {
    log.warn('The configuration changed; restart to apply it', {
      sections: needRestart,
    });
  }
}
