import type { Logger } from '@tessellation/core';

import { checkVersion, OldDatabase } from './version.js';

const LONGEST_DELAY = 3000;

export async function connectWithRetries(
  connect: () => Promise<string>,
  log: Logger,
  attempts: number,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const version = await connect();
      checkVersion(version);
      log.info('Connected', { attempt, version });
      return;
    } catch (error) {
      if (error instanceof OldDatabase) {
        throw error;
      }
      if (attempt >= attempts) {
        throw new Error('Could not connect to Oracle Database.', {
          cause: error,
        });
      }
      const delay = Math.min(200 * 2 ** (attempt - 1), LONGEST_DELAY);
      log.warn('Could not connect; retrying', {
        attempt,
        delayMs: delay,
        err: error,
      });
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
