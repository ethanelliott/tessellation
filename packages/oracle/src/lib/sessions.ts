import { currentSignal, type Logger } from '@tessellation/core';
import type oracledb from 'oracledb';

import type { Connections } from './connections.js';
import { cleanUp, committing, inTurn } from './interruption.js';
import {
  type Transaction,
  transactionMode,
  transactionOn,
  type TransactionOptions,
} from './transaction.js';

export class Sessions {
  constructor(
    private readonly connections: Connections,
    private readonly log: Logger,
  ) {}

  async use<R>(
    run: (connection: oracledb.Connection, autoCommit: boolean) => Promise<R>,
  ): Promise<R> {
    const connection = await this.connections.connect();
    try {
      return await committing(connection, (autoCommit) =>
        run(connection, autoCommit),
      );
    } finally {
      await this.leave(connection, currentSignal()?.aborted === true);
    }
  }

  async begin(options: TransactionOptions): Promise<Transaction> {
    const mode = transactionMode(options);
    const connection = await this.connections.connect();
    try {
      if (mode !== undefined) {
        await inTurn(connection, () => connection.execute(mode));
      }
    } catch (error) {
      await this.leave(connection, false);
      throw error;
    }
    return transactionOn(connection);
  }

  async leave(connection: oracledb.Connection, undo: boolean): Promise<void> {
    await cleanUp(async () => {
      if (undo) {
        await this.undo(connection);
      }
      await inTurn(connection, () => connection.close());
    }, this.log);
  }

  private async undo(connection: oracledb.Connection): Promise<void> {
    try {
      await inTurn(connection, () => connection.rollback());
    } catch (error) {
      this.log.warn('Rollback failed', { err: error });
    }
  }
}
