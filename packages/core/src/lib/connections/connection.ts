import { type Duration, toMilliseconds } from '../config/settings-schema.js';

/** What a connection tells its application, and the other way round. */
export interface ConnectionContext {
  /** Aborts when the connection has to end: it is stopped, or was silent for `silentAfter`. */
  readonly signal: AbortSignal;
  /** Call it once connected. */
  readonly up: () => void;
  /** Call it for every sign of life, such as a message, when there is a `silentAfter`. It means that the connection is up, too. */
  readonly alive: () => void;
}

/** Something that can drop at any time, and is then connected again. */
export interface ConnectionDefinition {
  /** Names the connection in its status, metrics and logs. */
  readonly name: string;
  /**
   * Connects, and stays for as long as the connection does. When it returns
   * or throws, the connection has dropped, and it runs again after a while.
   * Runs in the injection context.
   */
  readonly run: (context: ConnectionContext) => Promise<void>;
  /** The wait before connecting again, which doubles from `from` up to `to` while it keeps failing, and varies a little. Defaults to 1s and 1m. */
  readonly backoff?: { readonly from?: Duration; readonly to?: Duration };
  /** Once it was up for this long, the wait starts from the beginning. Defaults to 30s. */
  readonly settledAfter?: Duration;
  /** Without a call to `up()` or `alive()` for this long, the connection counts as dropped, also while it connects. By default, it may stay silent. */
  readonly silentAfter?: Duration;
  /**
   * The `connection` label of its metrics. Defaults to its name. Connections
   * with the same label count together, such as `device` for each device.
   */
  readonly metricLabel?: string;
}

/** What `provideConnection()` takes. */
export interface ProvidedConnection extends ConnectionDefinition {
  /** Whether the application is only ready while the connection is up. Defaults to false. */
  readonly readiness?: boolean;
}

export type ConnectionState =
  'connecting' | 'up' | 'waiting' | 'stopping' | 'stopped';

export interface ConnectionStatus {
  readonly name: string;
  /** `waiting` is the time between a drop and the next attempt, and `stopping` the time until `run` has ended. */
  readonly state: ConnectionState;
  /** When it got into this state. */
  readonly since: Date;
  /** Why it dropped or could not connect the last time, also when it is up again. */
  readonly lastError: Error | undefined;
}

export interface ConnectionTiming {
  readonly from: number;
  readonly to: number;
  readonly settledAfter: number;
  readonly silentAfter: number | undefined;
}

const DEFAULT_LONGEST_WAIT = 60_000;

export function timingOf(definition: ConnectionDefinition): ConnectionTiming {
  const { name, backoff = {}, settledAfter, silentAfter } = definition;
  const ms = (value: Duration, option: string): number =>
    toMilliseconds(value, `connection "${name}" ${option}`);
  const more = (value: Duration, option: string): number => {
    const duration = ms(value, option);
    if (duration === 0) {
      throw new Error(`Connection "${name}" needs a ${option} above 0.`);
    }
    return duration;
  };

  const from = more(backoff.from ?? '1s', 'backoff.from');
  const to =
    backoff.to === undefined
      ? Math.max(from, DEFAULT_LONGEST_WAIT)
      : ms(backoff.to, 'backoff.to');
  if (to < from) {
    throw new Error(
      `Connection "${name}" has a backoff.to that is shorter than its backoff.from.`,
    );
  }
  return {
    from,
    to,
    settledAfter: ms(settledAfter ?? '30s', 'settledAfter'),
    silentAfter:
      silentAfter === undefined ? undefined : more(silentAfter, 'silentAfter'),
  };
}
