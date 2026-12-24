import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { createApplication } from '../application/application.js';
import { withActor } from '../audit/audit.js';
import { ConfigError } from '../config/config-error.js';
import {
  provideConfigOptions,
  provideConfigValues,
} from '../config/config-options.js';
import { ConfigService } from '../config/config-service.js';
import { runInInjectionContext } from '../di/inject.js';
import type { Injector } from '../di/injector.js';
import { defineFlags, type Flags, provideFlags } from './flags.js';

const quiet = { logging: { level: 'silent' } };

async function started(
  flags: Flags,
  config?: Record<string, unknown>,
): Promise<Injector> {
  const app = createApplication({
    providers: [
      provideFlags(flags),
      provideConfigValues({
        ...quiet,
        ...(config === undefined ? {} : { flags: config }),
      }),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return app.injector;
}

const people = Array.from({ length: 5000 }, (_, index) => `user-${index}`);

describe('defineFlags()', () => {
  it('has defaults that the configuration replaces', async () => {
    const flags = defineFlags({ checkout: false, search: true, chat: '100%' });
    const byDefault = await started(flags);
    const configured = await started(flags, { checkout: 'true', search: '0%' });

    expect(runInInjectionContext(byDefault, () => flags.all())).toEqual({
      checkout: false,
      search: true,
      chat: true,
    });
    expect(runInInjectionContext(configured, () => flags.all())).toEqual({
      checkout: true,
      search: false,
      chat: true,
    });
  });

  it('asks for the current actor, or the id given', async () => {
    const flags = defineFlags({ beta: { for: ['ada', 'acme'] } });
    const injector = await started(flags);
    runInInjectionContext(injector, () => {
      const isOn = (): boolean => flags.isOn('beta');
      expect(isOn()).toBe(false);
      expect(withActor({ id: 'ada', kind: 'session' }, isOn)).toBe(true);
      expect(withActor({ id: 'bob', kind: 'session' }, isOn)).toBe(false);
      expect(flags.isOn('beta', 'acme')).toBe(true);
    });
  });

  it('is on for the same share of people, who stay as it grows', async () => {
    const flags = defineFlags({ search: '20%', chat: '20%' });
    const small = await started(flags);
    const large = await started(flags, {
      search: { share: '50%', for: 'extra' },
    });
    const on = (injector: Injector, name: 'chat' | 'search'): string[] =>
      runInInjectionContext(injector, () =>
        people.filter((id) => flags.isOn(name, id)),
      );

    const first = on(small, 'search');
    const grown = new Set(on(large, 'search'));
    expect(first.length / people.length).toBeCloseTo(0.2, 1);
    expect(grown.size / people.length).toBeCloseTo(0.5, 1);
    expect(first.every((id) => grown.has(id))).toBe(true);
    expect(on(small, 'search')).toEqual(first);

    const both = on(small, 'chat').filter((id) => first.includes(id));
    expect(both.length / people.length).toBeCloseTo(0.04, 1);
    runInInjectionContext(large, () => {
      expect(flags.isOn('search', 'extra')).toBe(true);
      expect(flags.isOn('search')).toBe(false);
    });
  });

  it.each([
    [{ serach: true }, 'serach'],
    [{ search: '120%' }, 'from 0% to 100%'],
    [{ search: 20 }, 'a share such as 20%'],
    [{ search: { share: 'half' } }, 'from 0% to 100%'],
    [{ search: { form: ['ada'] } }, 'form'],
  ])('refuses %j', async (config, message) => {
    const starting = started(defineFlags({ search: false }), config);
    await expect(starting).rejects.toThrow(ConfigError);
    await expect(starting).rejects.toThrow(message);
  });

  it('refuses a default that is not a rule', () => {
    expect(() => defineFlags({ search: '101%' })).toThrow('from 0% to 100%');
  });

  it('says that provideFlags() is missing', async () => {
    const flags = defineFlags({ search: true });
    const app = createApplication({ providers: [provideConfigValues(quiet)] });
    onTestFinished(() => app.stop());
    await app.start();
    expect(() =>
      runInInjectionContext(app.injector, () => flags.isOn('search')),
    ).toThrow('Add provideFlags() to providers');
  });

  it('follows changes of the configuration', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tessellation-flags-'));
    onTestFinished(() => rm(directory, { recursive: true }));
    const file = join(directory, 'application.yaml');
    await writeFile(file, 'logging: { level: silent }');
    const flags = defineFlags({ search: false });
    const app = createApplication({
      providers: [
        provideConfigOptions({ directory, profiles: [], env: {} }),
        provideFlags(flags),
      ],
    });
    onTestFinished(() => app.stop());
    await app.start();
    const isOn = (): boolean =>
      runInInjectionContext(app.injector, () => flags.isOn('search'));
    expect(isOn()).toBe(false);

    await writeFile(
      file,
      'logging: { level: silent }\nflags: { search: true }',
    );
    expect(await app.get(ConfigService).reload()).toEqual({
      applied: ['flags'],
      needRestart: [],
    });
    expect(isOn()).toBe(true);
  });
});
