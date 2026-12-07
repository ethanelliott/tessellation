import { describe, expect, it } from 'vitest';

import {
  defineConfig,
  inject,
  Logger,
  onStart,
  provideConfig,
  settings,
} from '../../index.js';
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
