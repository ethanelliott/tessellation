import {
  type Application,
  createApplication,
  LOG_SINK,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  inject as provided,
  vi,
} from 'vitest';

import { Database, provideDatabase } from '../index.js';

const server = provided('postgresUrl');
const name = `migration_lock_${randomHex(6)}`;
const url = Object.assign(new URL(server), { pathname: `/${name}` }).href;
const admin = new pg.Client(server);
const apps: Application[] = [];

beforeAll(async () => {
  await admin.connect();
  await admin.query(`create database ${name}`);
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

afterAll(async () => {
  await admin.query(`drop database ${name} with (force)`);
  await admin.end();
});

describe('the migration lock', () => {
  it('stops at once while another instance is migrating', async () => {
    const begun = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const migrations = {
      '001_slow.ts': {
        up: async () => {
          begun.resolve(undefined);
          await finish.promise;
        },
      },
    };
    const messages: string[] = [];
    const instance = (): Application => {
      const app = createApplication({
        providers: [
          provideConfigValues({ postgres: { url } }),
          provide(LOG_SINK, {
            useValue: { write: ({ message }) => messages.push(message) },
          }),
          provideDatabase({ migrations }),
        ],
      });
      apps.push(app);
      return app;
    };
    const migrating = instance();
    const first = migrating.start();
    await begun.promise;
    const waiting = instance();
    const second = waiting.start();
    await vi.waitFor(() => {
      expect(messages).toContain(
        'Waiting for another instance to finish migrating',
      );
    });
    const stoppedAt = performance.now();
    const [start] = await Promise.allSettled([second, waiting.stop()]);

    expect(start).toMatchObject({ reason: { name: 'ApplicationStateError' } });
    expect(performance.now() - stoppedAt).toBeLessThan(1000);
    finish.resolve(undefined);
    await first;
    expect(await migrating.injector.get(Database).migrationStatus()).toEqual([
      expect.objectContaining({ name: '001_slow.ts', state: 'applied' }),
    ]);
  });
});
