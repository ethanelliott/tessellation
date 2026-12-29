import type { Logger } from '../logging/logger.js';
import { ShutdownTimeoutError } from './application.js';
import { exitIfLingering } from './lingering.js';

type GuardLog = Pick<Logger, 'info' | 'warn' | 'error' | 'fatal'>;

export interface GuardOptions {
  readonly log: () => GuardLog;
  readonly signals: readonly NodeJS.Signals[];
  readonly handleErrors: boolean;
  readonly exitOnRepeat: boolean;
}

export class ProcessGuard {
  signalled = false;
  private crashed = false;

  constructor(
    private readonly shutDown: () => Promise<void>,
    private readonly options: GuardOptions,
  ) {}

  install(): void {
    for (const signal of this.options.signals) {
      process.on(signal, this.onSignal);
    }
    if (this.options.handleErrors) {
      process.on('uncaughtException', this.onUncaught);
      process.on('unhandledRejection', this.onRejection);
    }
  }

  readonly remove = (): void => {
    for (const signal of this.options.signals) {
      process.off(signal, this.onSignal);
    }
    if (this.options.handleErrors) {
      process.off('uncaughtException', this.onUncaught);
      process.off('unhandledRejection', this.onRejection);
    }
  };

  readonly stop = (): void => {
    if (this.signalled) {
      return;
    }
    this.signalled = true;
    const log = this.options.log();
    this.shutDown()
      .catch((error: unknown) => {
        log.error('Application did not shut down cleanly', { err: error });
        process.exitCode = 1;
        if (error instanceof ShutdownTimeoutError) {
          this.exit();
        }
      })
      .finally(() => {
        exitIfLingering(log);
      });
  };

  private readonly onSignal = (signal: NodeJS.Signals): void => {
    const log = this.options.log();
    if (!this.signalled) {
      log.info('Received signal; shutting down', { signal });
      this.stop();
    } else if (this.options.exitOnRepeat) {
      log.fatal('Received signal again; exiting immediately', { signal });
      this.exit();
    }
  };

  private readonly onUncaught = (error: unknown, origin: string): void => {
    const log = this.options.log();
    if (this.crashed) {
      log.fatal('Another uncaught error during shutdown; exiting now', {
        origin,
        err: error,
      });
      this.exit();
      return;
    }
    this.crashed = true;
    this.signalled = true;
    process.exitCode = 1;
    log.fatal('Uncaught error; shutting down', { origin, err: error });
    this.shutDown()
      .catch((caughtError: unknown) => {
        log.error('Application did not shut down cleanly', {
          err: caughtError,
        });
      })
      .finally(() => {
        this.exit();
      });
  };

  private readonly onRejection = (reason: unknown): void => {
    this.onUncaught(reason, 'unhandledRejection');
  };

  private exit(): void {
    this.remove();
    process.exit(1);
  }
}
