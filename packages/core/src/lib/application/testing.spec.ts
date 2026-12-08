import { describe, expect, it } from 'vitest';

import {
  createApplication,
  defineConfig,
  HealthServer,
  inject,
  Logger,
  onStart,
  provideConfig,
  provideConfigValues,
  provideHealthServer,
  settings,
} from '../../index.js';
import { provideTestConfig } from '../../integration.js';
import { createTestApplication } from '../../testing.js';

const Greeting = defineConfig('greeting', {
  text: settings.string().default('hello'),
});

class Greeter {
  static readonly providedIn = 'root';
  private readonly settings = inject(Greeting);

  greet(name: string): string {
    return `${this.settings.text}, ${name}`;
  }
}

describe('createTestApplication', () => {
  it('starts with only the given config, keeping log records', async () => {
    await using app = await createTestApplication({
      providers: [
        provideConfig(Greeting, {}),
        onStart(() => {
          inject(Logger).child('greeter').info('Started', { ready: true });
        }),
      ],
      config: { greeting: { text: 'hi' } },
    });

    expect(app.state).toBe('running');
    expect(app.get(Greeter).greet('ada')).toBe('hi, ada');
    expect(app.logs).toContainEqual(
      expect.objectContaining({
        message: 'Started',
        fields: expect.objectContaining({ ready: true }),
      }),
    );
  });

  it('applies test config above code defaults and beneath its config', async () => {
    const providers = [
      provideConfig(Greeting, { text: 'hello from code' }),
      provideTestConfig(Greeting, { text: 'hello from tests' }),
    ];

    await using tested = await createTestApplication({ providers });
    await using configured = await createTestApplication({
      providers,
      config: { greeting: { text: 'hello from config' } },
    });

    expect(tested.get(Greeter).greet('ada')).toBe('hello from tests, ada');
    expect(configured.get(Greeter).greet('ada')).toBe('hello from config, ada');
  });

  it('ignores test config outside a test application', async () => {
    await using app = createApplication({
      providers: [
        provideConfig(Greeting, { text: 'hello from code' }),
        provideTestConfig(Greeting, { text: 'hello from tests' }),
        provideConfigValues({}),
      ],
    });
    await app.start();

    expect(app.get(Greeter).greet('ada')).toBe('hello from code, ada');
  });

  it('serves health probes on a free local port', async () => {
    await using app = await createTestApplication({
      providers: [provideHealthServer()],
    });

    const address = app.get(HealthServer).address;
    expect(address?.address).toBe('127.0.0.1');
    expect(address?.port).not.toBe(8081);
    const response = await fetch(`http://127.0.0.1:${address?.port}/livez`);
    expect(response.status).toBe(200);
  });

  it('stops when disposed', async () => {
    const app = await createTestApplication({ providers: [] });

    await app[Symbol.asyncDispose]();

    expect(app.state).toBe('stopped');
  });

  it('rejects when the application cannot start', async () => {
    await expect(
      createTestApplication({
        providers: [
          onStart(() => {
            throw new Error('no database');
          }),
        ],
      }),
    ).rejects.toThrow('no database');
  });
});

describe('Application.get', () => {
  it('resolves tokens from the root injector', async () => {
    await using app = await createTestApplication({
      providers: [provideConfig(Greeting, {})],
    });

    expect(app.get(Greeting)).toEqual({ text: 'hello' });
    expect(app.get(Logger, { optional: true })).toBeInstanceOf(Logger);
  });
});
