import type { Logger } from '../logging/logger.js';
import { backoff, pause } from '../util/timing.js';
import {
  attemptConnection,
  type FinishedAttempt,
} from './connection-attempt.js';
import type {
  ConnectionContext,
  ConnectionState,
  ConnectionStatus,
  ConnectionTiming,
} from './connection.js';

const LEAVING_TIME = 5000;

export interface ConnectionSetup {
  readonly name: string;
  readonly run: (context: ConnectionContext) => Promise<void>;
  readonly timing: ConnectionTiming;
  readonly log: Logger;
  readonly metricLabel: string;
  readonly onDrop: () => void;
  readonly previous: Promise<void> | undefined;
}

export class SupervisedConnection {
  private readonly stopping = new AbortController();
  readonly ended: Promise<void>;
  private reportedDown = false;
  private current: ConnectionStatus;

  constructor(private readonly setup: ConnectionSetup) {
    this.current = {
      name: setup.name,
      state: 'connecting',
      since: new Date(),
      lastError: undefined,
    };
    this.ended = this.run();
  }

  get status(): ConnectionStatus {
    return this.current;
  }

  get metricLabel(): string {
    return this.setup.metricLabel;
  }

  isLeaving(): boolean {
    return this.isStopping() || this.current.state === 'stopped';
  }

  stop(): Promise<void> {
    if (!this.isLeaving()) {
      this.enter('stopping');
    }
    this.stopping.abort(
      new DOMException('The connection was stopped.', 'AbortError'),
    );
    return this.ended;
  }

  private async run(): Promise<void> {
    if (this.setup.previous !== undefined) {
      await this.afterPrevious(this.setup.previous);
    }
    await this.keepConnected();
    this.enter('stopped');
  }

  private async afterPrevious(previous: Promise<void>): Promise<void> {
    if (await takesLongerThan(LEAVING_TIME, previous)) {
      this.setup.log.warn(
        'Waiting for the connection of the same name that was stopped, which is still running',
      );
    }
    await previous;
  }

  private async keepConnected(): Promise<void> {
    const { run, timing } = this.setup;
    const { signal: stopping } = this.stopping;
    let failures = 0;
    while (!this.isStopping()) {
      this.enter('connecting');
      const attempt = await attemptConnection({
        run,
        silentAfter: timing.silentAfter,
        stopping,
        onUp: () => this.cameUp(),
      });
      if (this.isStopping()) {
        await attempt.runEnded;
        break;
      }
      this.wentDown(attempt);
      failures = (attempt.upForMs ?? -1) >= timing.settledAfter ? 0 : failures;
      await Promise.all([
        pauseUnlessStopped(backoff(failures, timing.from, timing.to), stopping),
        this.leave(attempt),
      ]);
      failures += 1;
    }
  }

  private isStopping(): boolean {
    return this.stopping.signal.aborted;
  }

  private enter(state: ConnectionState, lastError?: Error): void {
    this.current = {
      ...this.current,
      state,
      since: new Date(),
      ...(lastError === undefined ? {} : { lastError }),
    };
  }

  private cameUp(): void {
    this.enter('up');
    this.reportedDown = false;
    this.setup.log.info('Connected');
  }

  private wentDown({ error, upForMs }: FinishedAttempt): void {
    const { log, onDrop } = this.setup;
    this.enter('waiting', error);
    if (upForMs !== undefined) {
      onDrop();
      log.warn('Connection lost', { err: error });
    } else if (this.reportedDown) {
      log.debug('Still not connected', { err: error });
    } else {
      log.warn('Could not connect', { err: error });
    }
    this.reportedDown = true;
  }

  private async leave({ runEnded }: FinishedAttempt): Promise<void> {
    if (await takesLongerThan(LEAVING_TIME, runEnded)) {
      this.setup.log.warn(
        'A silent connection is still running although its signal aborted, and gets a new one beside it',
      );
    }
  }
}

async function takesLongerThan(
  ms: number,
  work: Promise<unknown>,
): Promise<boolean> {
  const done = new AbortController();
  const late = pauseUnlessStopped(ms, done.signal).then(() => true);
  const isLate = await Promise.race([work.then(() => false), late]);
  done.abort();
  return isLate;
}

async function pauseUnlessStopped(
  ms: number,
  stopping: AbortSignal,
): Promise<void> {
  try {
    await pause(ms, stopping);
  } catch (error) {
    if (!stopping.aborted) {
      throw error;
    }
  }
}
