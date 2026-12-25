import {
  inject,
  JOB_LOCK,
  type JobLease,
  type JobLock,
  Logger,
  provide,
  type Provider,
  settings,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';

import { checkTableName, CreatedTable } from './created-table.js';
import type { OracleDatabase } from './database.js';
import { Database, type DatabaseDefinition } from './definition.js';
import { insertUnlessThere } from './insert-unless-there.js';
import { sql } from './sql.js';
import { inMs, NOW } from './time.js';

export interface JobLockOptions {
  /** How long a lease lasts without renewal, such as `"30s"`. Defaults to 60s. */
  ttl?: settings.Duration;
  /** The table that holds the leases. Defaults to `tessellation_job_locks`. */
  table?: string;
  /** The database that holds the table. Defaults to `Database`. */
  database?: DatabaseDefinition;
}

const COLUMNS = `
  name varchar2(1000 char) primary key,
  holder varchar2(64),
  locked_until timestamp with local time zone,
  scheduled_at timestamp(3) with local time zone not null
`;

/** A `JOB_LOCK` backed by a table in Oracle. Needs `provideDatabase()`. */
export function provideJobLock({
  ttl: given = '1m',
  table = 'tessellation_job_locks',
  database = Database,
}: JobLockOptions = {}): Provider[] {
  const ttl = settings.toMilliseconds(given, 'provideJobLock() ttl');
  if (ttl < 1000) {
    throw new Error(
      `provideJobLock() needs a ttl of at least one second, not ${JSON.stringify(given)}.`,
    );
  }
  checkTableName('provideJobLock()', table);
  return [
    provide(JOB_LOCK, {
      useFactory: () => {
        const db = inject(database);
        return new OracleJobLock(db, ttl, new CreatedTable(db, table, COLUMNS));
      },
    }),
  ];
}

class OracleJobLock implements JobLock {
  private readonly log = inject(Logger).child('oracle.jobs');

  constructor(
    private readonly db: OracleDatabase,
    private readonly ttl: number,
    private readonly table: CreatedTable,
  ) {}

  async acquire(job: string, scheduledAt: Date): Promise<JobLease | undefined> {
    await this.table.ready();
    const holder = randomHex(16);
    if (!(await this.take(job, { holder, scheduledAt }))) {
      return undefined;
    }

    const renewal = setInterval(() => {
      this.renew(job, holder).catch((error: unknown) => {
        this.log.warn('Could not renew a job lock', { job, err: error });
      });
    }, this.ttl / 3);
    renewal.unref();

    return {
      release: async () => {
        clearInterval(renewal);
        await this.db.autonomous(sql`
          update ${this.table.name} set holder = null, locked_until = null
          where name = ${job} and holder = ${holder}`);
      },
    };
  }

  private async take(
    job: string,
    lease: { readonly holder: string; readonly scheduledAt: Date },
  ): Promise<boolean> {
    const { holder, scheduledAt } = lease;
    const { rowCount } = await this.db.autonomous(sql`
      update ${this.table.name}
      set holder = ${holder}, locked_until = ${inMs(this.ttl)}, scheduled_at = ${scheduledAt}
      where name = ${job} and (locked_until is null or locked_until <= ${NOW})
        and scheduled_at < ${scheduledAt}`);
    return (
      rowCount === 1 ||
      insertUnlessThere(
        this.db,
        sql`insert into ${this.table.name} (name, holder, locked_until, scheduled_at)
          select ${job}, ${holder}, ${inMs(this.ttl)}, ${scheduledAt} from dual
          where not exists (select 1 from ${this.table.name} where name = ${job})`,
      )
    );
  }

  private async renew(job: string, holder: string): Promise<void> {
    const { rowCount } = await this.db.autonomous(sql`
      update ${this.table.name} set locked_until = ${inMs(this.ttl)}
      where name = ${job} and holder = ${holder}`);
    if (rowCount !== 1) {
      this.log.warn(
        'Lost a job lock: its lease ran out, so another instance may run the job too',
        { job },
      );
    }
  }
}
