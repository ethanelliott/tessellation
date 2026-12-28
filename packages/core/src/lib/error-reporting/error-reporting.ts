import {
  type ConfigValues,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import { integer } from '../config/numeric-settings.js';
import { secret } from '../config/secret.js';
import { oneOf, type Settings, string } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { DestroyRef, Injector } from '../di/injector.js';
import type { Provider } from '../di/provider.js';
import type { LogRecord } from '../logging/format.js';
import { SEVERITY } from '../logging/log-levels.js';
import { Logger } from '../logging/logger.js';
import { provideRecorder, type Recorder } from '../recording/recorder.js';
import { randomHex } from '../tracing/ids.js';
import type { ErrorReport } from './error-report.js';
import { Sentry } from './sentry.js';

const errorReportingShape = {
  /** Where to send reports, by the DSN of a project in Sentry or a compatible service such as GlitchTip. */
  dsn: secret(/^https?:\/\/\S+$/, 'a DSN such as https://key@host/2'),
  /** Report log records at or above this level. */
  level: oneOf(['warn', 'error', 'fatal']).default('error'),
  /** Where the application runs, such as `production`. */
  environment: string(/\S/, 'a name').default('production'),
  /** The version running, such as a commit, to see which one brought an error. */
  release: string(/\S/, 'a version'),
  /** How many log records from the same request or job to send with an error. */
  history: integer(0, 100).default(20),
  /** The most reports to send per minute; the rest are counted in a warning. */
  maxPerMinute: integer(1, 10_000).default(60),
};

/** Settings under the `errorReporting` config section. */
export type ErrorReportingSettings = Settings<typeof errorReportingShape>;

/** The `errorReporting` config section. Overrides the settings passed to `provideErrorReporting()`. */
export const ErrorReportingConfig = defineConfig(
  'errorReporting',
  errorReportingShape,
  { registeredBy: 'provideErrorReporting()' },
);

/** Options of `provideErrorReporting()` that are code. */
export interface ErrorReportingOptions {
  /** Sends a report somewhere, besides `dsn` if that is set. Runs in the injection context. */
  report?: (report: ErrorReport) => unknown;
  /** Leaves out the reports it returns true for. A report it throws for is sent. */
  ignore?: (report: ErrorReport) => boolean;
}

const OWN_LOGGER = 'error-reporting';
const REMEMBERED = 1000;
const MINUTE = 60_000;

class ErrorReporter implements Recorder {
  private readonly injector = inject(Injector);
  private readonly settings = inject(ErrorReportingConfig);
  private readonly sending = new Set<Promise<void>>();
  private readonly recent: LogRecord[] = [];
  private readonly targets: readonly ((report: ErrorReport) => unknown)[];
  private minute = 0;
  private sent = 0;
  private skipped = 0;

  constructor(private readonly options: ErrorReportingOptions) {
    const { dsn } = this.settings;
    const sentry = dsn === undefined ? undefined : new Sentry(dsn.reveal());
    this.targets = [
      ...(sentry === undefined
        ? []
        : [(report: ErrorReport) => sentry.send(report)]),
      ...(options.report === undefined ? [] : [options.report]),
    ];
    inject(DestroyRef).onDestroy(async () => {
      await Promise.all(this.sending);
    });
  }

  get used(): boolean {
    return this.targets.length > 0;
  }

  log(record: LogRecord): void {
    if (record.logger === OWN_LOGGER) {
      return;
    }
    if (SEVERITY[record.level] >= SEVERITY[this.settings.level]) {
      this.report(record);
    }
    this.remember(record);
  }

  private remember(record: LogRecord): void {
    if (this.settings.history > 0 && unitOf(record) !== undefined) {
      this.recent.push(record);
      if (this.recent.length >= REMEMBERED * 2) {
        this.recent.splice(0, REMEMBERED);
      }
    }
  }

  private report(record: LogRecord): void {
    const { environment, release } = this.settings;
    const before = this.before(record);
    const id = randomHex(16);
    const report = { id, record, before, environment, release };
    if (!this.ignored(report) && this.allowed()) {
      for (const target of this.targets) {
        this.send(target, report);
      }
    }
  }

  private ignored(report: ErrorReport): boolean {
    try {
      return this.options.ignore?.(report) === true;
    } catch (error) {
      this.warn('Could not tell whether to ignore an error; reporting it', {
        report: report.id,
        err: error,
      });
      return false;
    }
  }

  private before(record: LogRecord): LogRecord[] {
    const unit = unitOf(record);
    const { history } = this.settings;
    return unit === undefined || history === 0
      ? []
      : this.recent.filter((other) => unitOf(other) === unit).slice(-history);
  }

  private allowed(): boolean {
    const minute = Math.floor(Date.now() / MINUTE);
    if (minute !== this.minute) {
      if (this.skipped > 0) {
        this.warn('Left out error reports past errorReporting.maxPerMinute', {
          reports: this.skipped,
        });
      }
      this.minute = minute;
      this.sent = 0;
      this.skipped = 0;
    }
    if (this.sent >= this.settings.maxPerMinute) {
      this.skipped += 1;
      return false;
    }
    this.sent += 1;
    return true;
  }

  private send(
    target: (report: ErrorReport) => unknown,
    report: ErrorReport,
  ): void {
    const work = this.sendTo(target, report);
    this.sending.add(work);
    void work.finally(() => this.sending.delete(work));
  }

  private async sendTo(
    target: (report: ErrorReport) => unknown,
    report: ErrorReport,
  ): Promise<void> {
    try {
      await runInInjectionContext(this.injector, () => target(report));
    } catch (error) {
      this.warn('Could not report an error', { report: report.id, err: error });
    }
  }

  private warn(message: string, fields: Record<string, unknown>): void {
    this.injector.get(Logger).child(OWN_LOGGER).warn(message, fields);
  }
}

function unitOf({ fields }: LogRecord): unknown {
  return fields['requestId'] ?? fields['traceId'];
}

/**
 * Reports errors to Sentry or a compatible service, or wherever `report` sends
 * them. Everything logged at `error` or above is reported: requests that failed
 * with a 5xx, jobs, uncaught errors, and what you log yourself. Without a `dsn`
 * or `report` it does nothing.
 *
 * ```ts
 * provideErrorReporting({ dsn: 'https://key@o1.ingest.sentry.io/2' })
 * ```
 */
export function provideErrorReporting(
  values?: ConfigValues<typeof ErrorReportingConfig>,
  options: ErrorReportingOptions = {},
): Provider[] {
  return [
    provideConfig(ErrorReportingConfig, values),
    provideRecorder(() => {
      const reporter = new ErrorReporter(options);
      return reporter.used ? reporter : undefined;
    }),
  ];
}
