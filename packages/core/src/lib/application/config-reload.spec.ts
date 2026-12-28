import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigError } from '../config/config-error.js';
import { provideConfigOptions } from '../config/config-options.js';
import { defineConfig, provideConfig } from '../config/config-section.js';
import { ConfigService } from '../config/config-service.js';
import { liveConfig, onConfigChange } from '../config/live-config.js';
import { integer } from '../config/numeric-settings.js';
import { string } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import type { LogRecord } from '../logging/format.js';
import { LOG_SINK, Logger } from '../logging/logger.js';
import { type Application, createApplication } from './application.js';
import { provideConfigReload } from './config-reload.js';

const LimitsConfig = defineConfig('limits', {
  max: integer(0, 100).default(1),
});
const ShopConfig = defineConfig('shop', { name: string().default('Shop') });

class Limiter {
  private readonly limits = liveConfig(LimitsConfig);
  readonly onStart = inject(LimitsConfig);

  get max(): number {
    return this.limits().max;
  }
}

let directory: string;
let app: Application;
let logs: LogRecord[];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tessellation-reload-'));
  logs = [];
});

afterEach(async () => {
  await app.stop();
  await rm(directory, { recursive: true });
});

async function write(yaml: string): Promise<void> {
  const file = join(directory, 'application.yaml');
  await writeFile(`${file}.new`, yaml);
  await rename(`${file}.new`, file);
}

async function start(yaml: string, ...providers: Provider[]): Promise<void> {
  await write(yaml);
  app = createApplication({
    providers: [
      provideConfigOptions({ directory, profiles: [], env: {} }),
      provideConfig(LimitsConfig),
      provideConfig(ShopConfig),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      Limiter,
      ...providers,
    ],
  });
  await app.start();
}

const messages = (): string[] => logs.map(({ message }) => message);

describe('ConfigService.reload()', () => {
  it('gives new values to what follows them, and only those', async () => {
    await start('limits: { max: 5 }\nshop: { name: One }');
    const limiter = app.get(Limiter);
    const config = app.get(ConfigService);
    const shop = config.section(ShopConfig);
    const changes: unknown[] = [];
    const stop = runInInjectionContext(app.injector, () =>
      onConfigChange(LimitsConfig, (value, previous) => {
        changes.push([previous.max, value.max, inject(Limiter).max]);
      }),
    );
    expect(limiter.max).toBe(5);

    await write('limits: { max: 9 }\nshop: { name: One }');
    expect(await config.reload()).toEqual({
      applied: ['limits'],
      needRestart: [],
    });

    expect(limiter.max).toBe(9);
    expect(limiter.onStart.max).toBe(5);
    expect(changes).toEqual([[5, 9, 9]]);
    expect(config.section(ShopConfig)).toBe(shop);
    expect(await config.reload()).toEqual({ applied: [], needRestart: [] });

    stop();
    await write('limits: { max: 10 }\nshop: { name: Two }');
    expect(await config.reload()).toEqual({
      applied: ['limits'],
      needRestart: ['shop'],
    });
    expect(changes).toHaveLength(1);
  });

  it('keeps everything when any of it is invalid', async () => {
    await start('limits: { max: 5 }');
    const config = app.get(ConfigService);

    await write('limits: { max: 6 }\nshop: { name: 3 }\nshpo: {}');
    await expect(config.reload()).rejects.toThrow(ConfigError);
    expect(app.get(Limiter).max).toBe(5);

    await write('limits: { max: [');
    await expect(config.reload()).rejects.toThrow(ConfigError);
    expect(app.get(Limiter).max).toBe(5);
  });

  it('reads the files of placeholders again', async () => {
    const secret = join(directory, 'max');
    await writeFile(join(directory, 'first'), '3');
    await writeFile(join(directory, 'second'), '4');
    await symlink(join(directory, 'first'), secret);
    await start(`limits: { max: "\${file:${secret}}" }`);
    expect(app.get(Limiter).max).toBe(3);

    await symlink(join(directory, 'second'), `${secret}.new`);
    await rename(`${secret}.new`, secret);
    await app.get(ConfigService).reload();

    expect(app.get(Limiter).max).toBe(4);
  });

  it('runs every listener, and says which failed', async () => {
    await start('limits: { max: 1 }');
    const applied = vi.fn();
    runInInjectionContext(app.injector, () => {
      onConfigChange(LimitsConfig, () => {
        throw new Error('No room');
      });
      onConfigChange(LimitsConfig, () => Promise.reject(new Error('Too late')));
      onConfigChange(LimitsConfig, applied);
    });

    await write('limits: { max: 2 }');
    const reloading = app.get(ConfigService).reload();

    await expect(reloading).rejects.toMatchObject({
      errors: [{ message: 'No room' }, { message: 'Too late' }],
    });
    expect(applied).toHaveBeenCalledOnce();
    expect(app.get(Limiter).max).toBe(2);
  });
});

describe('provideConfigReload()', () => {
  it('changes the log levels of loggers that exist', async () => {
    await start('logging: { level: info }', provideConfigReload({ every: 10 }));
    const root = app.get(Logger);
    const database = root.child('database');
    const pool = database.child('pool');
    expect(pool.isEnabled('debug')).toBe(false);

    await write('logging: { level: warn, levels: { database: debug } }');
    await vi.waitFor(() => {
      expect(pool.isEnabled('debug')).toBe(true);
    });

    expect(database.isEnabled('debug')).toBe(true);
    expect(root.isEnabled('info')).toBe(false);
  });

  it('logs what it applied and what needs a restart', async () => {
    await start('limits: { max: 1 }', provideConfigReload({ every: 10 }));
    app.get(Limiter);

    await write(
      'limits: { max: 2 }\nshop: { name: New }\nlogging: { format: json }',
    );
    await vi.waitFor(() => {
      expect(messages()).toContain(
        'The configuration changed; restart to apply it',
      );
    });

    expect(logs).toContainEqual(
      expect.objectContaining({
        message: 'Applied the changed configuration',
        fields: { sections: ['logging', 'limits'] },
      }),
    );
    expect(logs.at(-1)?.fields).toEqual({ sections: ['shop'] });
    expect(messages()).toContain(
      'Changes to logging other than its levels need a restart',
    );
  });

  it('logs an invalid change once, and applies the next valid one', async () => {
    await start('limits: { max: 1 }', provideConfigReload({ every: 5 }));
    const problem = 'Could not apply the changed configuration';
    const problems = (): number =>
      messages().filter((message) => message === problem).length;
    const reload = vi.spyOn(app.get(ConfigService), 'reload');

    await write('limits: { max: many }');
    await vi.waitFor(() => {
      expect(reload.mock.calls.length).toBeGreaterThan(5);
    });
    expect(problems()).toBe(1);

    await write('limits: { max: 7 }');
    await vi.waitFor(() => {
      expect(app.get(Limiter).max).toBe(7);
    });
    expect(problems()).toBe(1);
  });

  it('needs a sensible interval', () => {
    expect(() => provideConfigReload({ every: 0 })).toThrow(RangeError);
    app = createApplication();
  });
});
