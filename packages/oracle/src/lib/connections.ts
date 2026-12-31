import oracledb from 'oracledb';

import { connectionAttributes, type OracleSettings } from './config.js';
import { connectWith } from './interruption.js';
import { quote } from './names.js';

const SESSION =
  "alter session set time_zone = '+00:00' nls_numeric_characters = '.,' nls_date_format = 'YYYY-MM-DD' nls_length_semantics = 'BYTE'";

export async function prepareSession(
  connection: oracledb.Connection,
  schema: string | undefined,
): Promise<void> {
  await connection.execute(SESSION);
  if (schema !== undefined) {
    await connection.execute(
      `alter session set current_schema = ${quote(schema)}`,
    );
  }
}

export interface PoolUse {
  readonly busy: number;
  readonly idle: number;
  readonly waiting: number;
}

export class Connections {
  private pool: oracledb.Pool | undefined;
  private opening: Promise<oracledb.Pool> | undefined;
  private closed = false;

  constructor(private readonly settings: OracleSettings) {}

  async connect(): Promise<oracledb.Connection> {
    const connection = await connectWith(async () =>
      (await this.open()).getConnection(),
    );
    connection.callTimeout = this.settings.statementTimeout ?? 0;
    return connection;
  }

  async separate(): Promise<oracledb.Connection> {
    const connection = await oracledb.getConnection({
      ...connectionAttributes(this.settings),
      ...timeouts(this.settings),
    });
    await prepareSession(connection, this.settings.schema);
    return connection;
  }

  get use(): PoolUse {
    const { pool } = this;
    const statistics = pool?.getStatistics();
    const open = pool?.connectionsOpen ?? 0;
    const busy = pool?.connectionsInUse ?? 0;
    return {
      busy,
      idle: open - busy,
      waiting: statistics?.currentQueueLength ?? 0,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    const [opened] = await Promise.allSettled([this.opening]);
    this.pool = undefined;
    if (opened.status === 'fulfilled') {
      await opened.value?.close(0);
    }
  }

  private async open(): Promise<oracledb.Pool> {
    if (this.closed) {
      throw new Error('The database is closed.');
    }
    this.opening ??= this.create();
    try {
      return await this.opening;
    } catch (error) {
      this.opening = undefined;
      throw error;
    }
  }

  private async create(): Promise<oracledb.Pool> {
    const { settings } = this;
    const pool = await oracledb.createPool({
      ...connectionAttributes(settings),
      ...timeouts(settings),
      poolMin: 0,
      poolMax: settings.max,
      poolIncrement: 1,
      poolTimeout: Math.ceil(settings.idleTimeout / 1000),
      queueTimeout: settings.connectionTimeout,
      stmtCacheSize: settings.preparedStatements,
      enableStatistics: true,
      sessionCallback: (connection, _tag, done) => {
        prepareSession(connection, settings.schema).then(
          () => {
            done();
          },
          (error: unknown) => {
            done(error instanceof Error ? error : new Error(String(error)));
          },
        );
      },
    });
    this.pool = pool;
    return pool;
  }
}

function timeouts({
  connectionTimeout,
}: OracleSettings): Pick<
  oracledb.ConnectionAttributes,
  'connectTimeout' | 'transportConnectTimeout'
> {
  const seconds = Math.max(1, Math.ceil(connectionTimeout / 1000));
  return { connectTimeout: seconds, transportConnectTimeout: seconds };
}
