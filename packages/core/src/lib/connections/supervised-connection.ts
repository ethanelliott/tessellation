import type { Logger } from '../logging/logger.js';
import type { Counter } from '../metrics/metrics.js';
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
  readonly drops: Counter;
}

export class SupervisedConnection {
  private readonly stopping = new AbortController();
  private readonly ended: Promise<void>;
  private reportedDown = false;
  private current: ConnectionStatus;

  constructor(private readonly setup: ConnectionSetup) {
    const { name, drops } = setup;
    this.current = {
      name,
      state: 'connecting',
      since: new Date(),
      lastError: undefined,
    };
    drops.inc({ connection: name }, 0);
    this.ended = this.keepConnected();
  }

  get status(): ConnectionStatus {
    return this.current;
  }

  stop(): Promise<void> {
    this.stopping.abort(
      new DOMException('The connection was stopped.', 'AbortError'),
    );
    return this.ended;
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
    this.enter('stopped');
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
    const { log, drops, name } = this.setup;
    this.enter('waiting', error);
    if (upForMs !== undefined) {
      drops.inc({ connection: name });
      log.warn('Connection lost', { err: error });
    } else if (this.reportedDown) {
      log.debug('Still not connected', { err: error });
    } else {
      log.warn('Could not connect', { err: error });
    }
    this.reportedDown = true;
  }

  private async leave({ runEnded }: FinishedAttempt): Promise<void> {
    const left = new AbortController();
    const late = pauseUnlessStopped(LEAVING_TIME, left.signal).then(
      () => 'late',
    );
    if ((await Promise.race([runEnded, late])) === 'late') {
      this.setup.log.warn(
        'A silent connection is still running although its signal aborted, and gets a new one beside it',
      );
    }
    left.abort();
  }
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
