import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TLSSocket } from 'node:tls';

import {
  createApplication,
  currentSignal,
  interruptible,
  MetricsRegistry,
  provideConfigValues,
  uninterruptible,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import {
  describe,
  expect,
  it,
  onTestFinished,
  inject as provided,
  vi,
} from 'vitest';

import { Database, provideDatabase, sql } from '../index.js';

const url = provided('postgresUrl');
const left = new Error('The client left.');

interface Started {
  readonly db: Database;
  readonly metrics: () => Promise<string>;
}

async function started(postgres: object = {}): Promise<Started> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        postgres: { url, ...postgres },
      }),
      provideDatabase(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return {
    db: app.injector.get(Database),
    metrics: async () => app.injector.get(MetricsRegistry).render(),
  };
}

async function table(db: Database): Promise<ReturnType<typeof sql>> {
  const name = sql.identifier(`interruption_${randomHex(6)}`);
  await db.query(sql`create table ${name} (id int)`);
  onTestFinished(async () => {
    const { db: cleaning } = await started();
    await cleaning.query(sql`drop table ${name}`);
  });
  return name;
}

const slow = (db: Database): Promise<unknown> =>
  db.query(sql`select pg_sleep(60)`);

async function interrupted(
  work: () => Promise<unknown>,
  after = 30,
): Promise<{ outcome: unknown; tookMs: number }> {
  const client = new AbortController();
  const running = interruptible(client.signal, work).catch(
    (error: unknown) => error,
  );
  await sleep(after);
  const startedAt = performance.now();
  client.abort(left);
  const outcome = await running;
  return { outcome, tookMs: performance.now() - startedAt };
}

describe('queries inside interruptible()', () => {
  it('end on the server, and give their connection back', async () => {
    const { db, metrics } = await started({ max: 1 });
    const session = await db.value(sql`select pg_backend_pid()`);
    const { outcome, tookMs } = await interrupted(() => slow(db));
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(1000);
    expect(await db.value(sql`select pg_backend_pid()`)).toBe(session);
    expect(await metrics()).toMatch(
      /db_query_duration_seconds_count\{.*outcome="interrupted"\} 1/,
    );
  });

  it('do not start once the signal has aborted', async () => {
    const { db } = await started();
    const query = vi.spyOn(db.pool, 'connect');
    const running = interrupted(async () => {
      await sleep(60);
      return db.query(sql`select 1`);
    });
    expect((await running).outcome).toBe(left);
    expect(query).not.toHaveBeenCalled();
  });

  it('stop waiting for a connection, which others get later', async () => {
    const { db } = await started({ max: 1 });
    const free = Promise.withResolvers<undefined>();
    const holding = db.transaction(async () => free.promise);
    const { outcome, tookMs } = await interrupted(() =>
      db.query(sql`select 1`),
    );
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(1000);
    free.resolve(undefined);
    await holding;
    expect(await db.value(sql`select 1`)).toBe(1);
    expect(db.pool.idleCount).toBe(1);
  });

  it('keep an error of their own', async () => {
    const { db } = await started();
    const { signal } = new AbortController();
    await expect(
      interruptible(signal, () => db.query(sql`select 1 / 0`)),
    ).rejects.toThrow('division by zero');
  });

  it('never end the query that has the connection next', async () => {
    const { db } = await started({ max: 1 });
    const others = new Set<string>();
    let ended = 0;
    for (let run = 0; run < 250 || ended < 20; run += 1) {
      const signal = AbortSignal.timeout(1 + (run % 6));
      const [first, next] = await Promise.allSettled([
        interruptible(signal, () => db.query(sql`select pg_sleep(0.003)`)),
        db.query(sql`select pg_sleep(0.001)`),
      ]);
      ended += first.status === 'rejected' ? 1 : 0;
      others.add(next.status);
    }
    expect([...others]).toEqual(['fulfilled']);
  }, 60_000);

  it('end together, without a warning about their number', async () => {
    const { db } = await started({ max: 4 });
    const warned = vi.fn();
    process.on('warning', warned);
    onTestFinished(() => void process.off('warning', warned));
    const { outcome } = await interrupted(async () => {
      const all = Array.from({ length: 30 }, () => slow(db));
      const settled = await Promise.allSettled(all);
      return settled.filter((one) => one.status === 'rejected');
    });
    expect(outcome).toEqual(
      Array.from({ length: 30 }, () => ({ status: 'rejected', reason: left })),
    );
    expect(warned).not.toHaveBeenCalled();
    expect(await db.value(sql`select 1`)).toBe(1);
  });

  it('end on a replica, which goes on being used', async () => {
    const replica = new URL(url);
    replica.searchParams.set('application_name', 'the-replica');
    const { db } = await started({ replicas: [replica.href], max: 1 });
    const onReplica = (): Promise<unknown> =>
      db.onReplica(() => db.value(sql`show application_name`));
    const { outcome } = await interrupted(() => db.onReplica(() => slow(db)));
    expect(outcome).toBe(left);
    expect(await onReplica()).toBe('the-replica');
    const { outcome: whileWaiting } = await interrupted(() =>
      Promise.all([db.onReplica(() => slow(db)), db.onReplica(() => slow(db))]),
    );
    expect(whileWaiting).toBe(left);
    expect(await onReplica()).toBe('the-replica');
  });

  it('end while streaming rows', async () => {
    const { db } = await started({ max: 1 });
    const seen: unknown[] = [];
    const { outcome } = await interrupted(async () => {
      const rows = db.stream(
        sql`select n, pg_sleep(case when n > 2 then 60 else 0 end) from generate_series(1, 9) n`,
        { batch: 1 },
      );
      for await (const row of rows) {
        seen.push(row);
      }
    });
    expect(outcome).toBe(left);
    expect(seen).toHaveLength(2);
    expect(await db.value(sql`select 1`)).toBe(1);
  });
});

describe('transactions inside interruptible()', () => {
  it('roll back when a query was interrupted', async () => {
    const { db } = await started({ max: 1 });
    const items = await table(db);
    const { outcome } = await interrupted(() =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        await Promise.all([slow(db), slow(db)]);
      }),
    );
    expect(outcome).toBe(left);
    expect(await db.many(sql`select * from ${items}`)).toEqual([]);
  });

  it('commit once their work is done, and run afterCommit()', async () => {
    const { db } = await started();
    const items = await table(db);
    const client = new AbortController();
    const signals: unknown[] = [];
    await interruptible(client.signal, () =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        await db.afterCommit(async () => {
          signals.push(currentSignal());
          await db.query(sql`insert into ${items} values (2)`);
        });
        client.abort(left);
      }),
    );
    expect(signals).toEqual([undefined]);
    expect(await db.many(sql`select * from ${items}`)).toHaveLength(2);
  });

  it('go on when only a nested one was interrupted', async () => {
    const { db } = await started({ max: 1 });
    const items = await table(db);
    const { signal } = new AbortController();
    await interruptible(signal, () =>
      db.transaction(async () => {
        await db.query(sql`insert into ${items} values (1)`);
        const { outcome } = await interrupted(() =>
          db.transaction(async () => {
            await db.query(sql`insert into ${items} values (2)`);
            await slow(db);
          }),
        );
        expect(outcome).toBe(left);
        await db.query(sql`insert into ${items} values (3)`);
      }),
    );
    expect(await db.many(sql`select id from ${items}`)).toEqual([
      { id: 1 },
      { id: 3 },
    ]);
  });

  it('are not run again', async () => {
    const { db } = await started({ transactionRetries: 5 });
    const client = new AbortController();
    const work = vi.fn(async () => {
      client.abort(left);
      await Promise.reject(
        Object.assign(new Error('again'), { code: '40001' }),
      );
    });
    await expect(
      interruptible(client.signal, () => db.transaction(work)),
    ).rejects.toBe(left);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('leave queries in uninterruptible() alone', async () => {
    const { db } = await started();
    const items = await table(db);
    const { outcome } = await interrupted(async () => {
      await uninterruptible(() =>
        db.transaction(async () => {
          await db.query(sql`select pg_sleep(0.1)`);
          await db.query(sql`insert into ${items} values (1)`);
        }),
      );
      await db.query(sql`insert into ${items} values (2)`);
    });
    expect(outcome).toBe(left);
    expect(await db.many(sql`select id from ${items}`)).toEqual([{ id: 1 }]);
  });
});

interface Proxy {
  readonly url: string;
  readonly server: Server;
  readonly cancels: { encrypted: boolean }[];
}

const CANCEL = 80_877_102;
const SSL = 80_877_103;

async function first(socket: Socket): Promise<{ bytes: Buffer; code: number }> {
  const [bytes] = (await once(socket, 'data')) as [Buffer];
  return { bytes, code: bytes.readInt32BE(4) };
}

async function proxy(certificate?: {
  key: Buffer;
  cert: Buffer;
}): Promise<Proxy> {
  const target = new URL(url);
  const cancels: { encrypted: boolean }[] = [];
  const forward = async (raw: Socket): Promise<void> => {
    let socket = raw;
    let { bytes, code } = await first(socket);
    if (certificate !== undefined && code === SSL) {
      raw.write('S');
      socket = new TLSSocket(raw, { isServer: true, ...certificate });
      ({ bytes, code } = await first(socket));
    }
    if (code === CANCEL) {
      cancels.push({ encrypted: socket !== raw });
    }
    const upstream = connect(
      target.port === '' ? 5432 : Number(target.port),
      target.hostname,
    );
    upstream.write(bytes);
    socket.pipe(upstream).pipe(socket);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
  };
  const server = createServer((socket) => void forward(socket));
  onTestFinished(() => void server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const through = new URL(url);
  through.hostname = '127.0.0.1';
  through.port = String(typeof address === 'object' ? address?.port : address);
  return { url: through.href, server, cancels };
}

function certificate(): { key: Buffer; cert: Buffer } {
  const directory = mkdtempSync(path.join(tmpdir(), 'tessellation-pg-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const key = path.join(directory, 'key');
  const cert = path.join(directory, 'cert');
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
      ...['-keyout', key, '-out', cert, '-subj', '/CN=localhost'],
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

describe('asking the server to end a query', () => {
  it('is encrypted when the connection is', async () => {
    const { url: through, cancels } = await proxy(certificate());
    const encrypted = new URL(through);
    encrypted.searchParams.set('sslmode', 'no-verify');
    const { db } = await started({ url: encrypted.href, max: 1 });
    const { outcome, tookMs } = await interrupted(() => slow(db));
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(1000);
    expect(cancels).toEqual([{ encrypted: true }]);
    expect(await db.value(sql`select 1`)).toBe(1);
  });

  it('drops the connection when the server cannot be asked', async () => {
    const { url: through, server } = await proxy();
    const { db } = await started({ url: through, max: 1 });
    await db.query(sql`select 1`);
    server.close();
    const { outcome, tookMs } = await interrupted(() => slow(db));
    expect(outcome).toBe(left);
    expect(tookMs).toBeLessThan(1000);
    expect(db.pool.totalCount).toBe(0);
  });
});
