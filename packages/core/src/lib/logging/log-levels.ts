import { defaultsOf } from '../config/config-section.js';
import { inject } from '../di/inject.js';
import {
  LoggingConfig,
  type LoggingSettings,
  type LogThreshold,
} from './logging-config.js';

export const SEVERITY: Record<LogThreshold, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Number.POSITIVE_INFINITY,
};

type Levels = Pick<LoggingSettings, 'level' | 'levels'>;

export class LogLevels {
  version = 0;
  private settings: Levels = loggingSettings();

  update(settings: Levels): void {
    this.settings = settings;
    this.version += 1;
  }

  thresholdFor(name: string): number {
    const { level: fallback } = this.settings;
    const levels: Readonly<Record<string, LogThreshold | undefined>> =
      this.settings.levels;
    const segments = name === '' ? [] : name.split('.');

    for (let length = segments.length; length > 0; length -= 1) {
      const level = levels[segments.slice(0, length).join('.')];
      if (level !== undefined) {
        return SEVERITY[level];
      }
    }

    return SEVERITY[fallback];
  }
}

export function loggingSettings(): LoggingSettings {
  return inject(LoggingConfig, { optional: true }) ?? defaultsOf(LoggingConfig);
}
