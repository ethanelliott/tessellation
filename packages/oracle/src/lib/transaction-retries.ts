import {
  type Counter,
  currentSignal,
  inject,
  type Logger,
  MetricsRegistry,
} from '@tessellation/core';
import { pause } from '@tessellation/core/integration';

import { DEADLOCK, NOT_SERIALIZABLE, oracleCode } from './errors.js';

export class TransactionRetries {
  private readonly counter: Counter = inject(MetricsRegistry).counter(
    'db_transaction_retries_total',
    'Transactions run again after a serialization failure or deadlock.',
    { labels: ['database', 'reason'] },
  );

  constructor(
    private readonly database: string,
    private readonly log: Logger,
  ) {}

  async run<R>(attempt: () => Promise<R>, retries: number): Promise<R> {
    if (!Number.isInteger(retries) || retries < 0) {
      throw new TypeError(
        `transaction() needs retries to be a whole number of 0 or more, not ${retries}.`,
      );
    }
    for (let failures = 0; ; failures += 1) {
      try {
        return await attempt();
      } catch (error) {
        const code = oracleCode(error);
        if (
          failures >= retries ||
          (code !== DEADLOCK && code !== NOT_SERIALIZABLE)
        ) {
          throw error;
        }
        const delay =
          Math.min(10 * 2 ** failures, 1000) * (0.5 + Math.random());
        this.log.warn('Retrying transaction', {
          oracleCode: code,
          attempt: failures + 1,
          retries,
          delayMs: Math.round(delay),
        });
        this.counter.inc({
          database: this.database,
          reason: code === DEADLOCK ? 'deadlock' : 'serialization',
        });
        await pause(delay, currentSignal());
      }
    }
  }
}
