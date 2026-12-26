import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createApplication,
  defineConfig,
  inject,
  onStart,
  provideCommand,
  provideConfig,
  provideConfigOptions,
  provideDoctorCheck,
  type Provider,
  runCommand,
  settings,
} from '../../index.js';

const PaymentsConfig = defineConfig('payments', {
  key: settings.secret(),
  keys: settings.list(settings.secret()),
  copy: settings.secret(),
  url: settings.string(),
  sandbox: settings.boolean().default(false),
});

let out = '';
let directory: string;

beforeEach(() => {
  out = '';
  directory = mkdtempSync(join(tmpdir(), 'tessellation-doctor-'));
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    out += stripVTControlCharacters(String(text));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

async function doctor(
  yaml: string,
  {
    env = {},
    args = [],
    providers = [],
  }: {
    env?: Record<string, string>;
    args?: string[];
    providers?: Provider[];
  } = {},
): Promise<number> {
  writeFileSync(join(directory, 'application.yaml'), yaml);
  await using app = createApplication({
    providers: [
      provideConfigOptions({ directory, env, profiles: ['prod'] }),
      provideConfig(PaymentsConfig),
      ...providers,
    ],
  });
  return await runCommand(app, ['doctor', ...args]);
}

describe('doctor', () => {
  it('finds nothing in a sound application, without starting it', async () => {
    const started = vi.fn();
    expect(
      await doctor('payments: { url: https://pay.example }', {
        providers: [onStart(started)],
      }),
    ).toBe(0);
    expect(out).toBe(
      '\nThe application, with the profile prod:\n\n  ✓ Nothing to fix.\n',
    );
    expect(started).not.toHaveBeenCalled();
  });

  it('fails on invalid configuration', async () => {
    expect(await doctor('payments: { sandbox: perhaps }\npayment: {}')).toBe(1);
    expect(out).toContain('✗ payments.sandbox: ');
    expect(out).toContain('✗ payment: Unknown config section.');
    expect(out).toContain('2 problems, 0 suggestions.');
  });

  it('advises on placeholders without a value, and skips what needs them', async () => {
    const check = provideDoctorCheck({
      name: 'payments',
      run: () => {
        inject(PaymentsConfig);
        return [];
      },
    });
    expect(
      await doctor('payments: { url: "${env:PAY_URL}" }', {
        providers: [check],
      }),
    ).toBe(0);
    expect(out).toContain(
      '! payments.url: Environment variable PAY_URL is not set.',
    );
    expect(out).toContain(
      '! Did not check payments, because the configuration is not complete here.',
    );
    expect(out).toContain('0 problems, 2 suggestions.');
  });

  it('finds secrets written in the files, without showing them', async () => {
    const yaml = [
      'payments:',
      '  key: hunter2',
      '  keys: ["${env:FIRST}", hunter3]',
      '  copy: ${payments.key}',
    ].join('\n');
    expect(await doctor(yaml, { env: { FIRST: 'x' } })).toBe(1);
    expect(out).toMatch(
      /✗ payments\.key is a secret, and is written in .*application\.yaml\./,
    );
    expect(out).toContain('✗ payments.keys');
    expect(out).toContain('2 problems, 0 suggestions.');
    expect(out).not.toContain('hunter');
  });

  it('advises on secrets that fall back to a default', async () => {
    const yaml = 'payments: { key: "${env:PAY_KEY:-hunter2}" }';
    expect(await doctor(yaml)).toBe(0);
    expect(out).toContain(
      '! payments.key is a secret, and here it is the default written in',
    );
    out = '';
    expect(await doctor(yaml, { env: { PAY_KEY: 'x' } })).toBe(0);
    expect(out).toContain('Nothing to fix.');
  });

  it('advises on logging meant for development', async () => {
    expect(await doctor('logging: { level: debug, format: pretty }')).toBe(0);
    expect(out).toContain('logging.level');
    expect(out).toContain('logging.format');
  });

  it('runs the checks of the application, and those that connect when asked', async () => {
    const providers = [
      provideDoctorCheck({
        name: 'the sandbox',
        run: () =>
          Promise.resolve([
            { level: 'problem', message: 'Payments are fake.', fix: 'Pay.' },
          ]),
      }),
      provideDoctorCheck({
        name: 'the bank',
        connects: true,
        run: () => Promise.reject(new Error('closed')),
      }),
    ];
    expect(await doctor('', { providers })).toBe(1);
    expect(out).toContain('  ✗ Payments are fake.\n    Pay.\n');
    expect(out).toContain('1 problem, 0 suggestions.');
    expect(await doctor('', { providers, args: ['--connect'] })).toBe(1);
    expect(out).toContain('✗ Could not check the bank: closed');
  });

  it("gives way to an application's own command of that name", async () => {
    const run = vi.fn();
    const own = provideCommand({ name: 'doctor', start: false, run });
    expect(await doctor('', { providers: [own] })).toBe(0);
    expect(run).toHaveBeenCalledOnce();
    expect(out).toBe('');
  });
});
