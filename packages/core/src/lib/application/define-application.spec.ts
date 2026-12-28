import { describe, expect, it } from 'vitest';

import {
  ApplicationConfig,
  defineApplication,
  HealthServer,
  inject,
  onStart,
  provideHealthServer,
  provideObservability,
  Tracer,
} from '../../index.js';
import { createTestApplication } from '../../testing.js';

class Counter {
  count = 0;
}

describe('defineApplication', () => {
  it('describes an application that can be started more than once', async () => {
    const app = defineApplication({
      name: 'notes',
      providers: [
        onStart(() => {
          inject(Counter).count += 1;
        }),
      ],
    });

    await using first = await createTestApplication(app);
    await using second = await createTestApplication(app);

    expect(first.get(ApplicationConfig).name).toBe('notes');
    expect(first.get(Counter).count).toBe(1);
    expect(second.get(Counter)).not.toBe(first.get(Counter));
  });
});

describe('provideHealthServer', () => {
  it('starts before hooks that are listed before it', async () => {
    const listening: boolean[] = [];

    await using app = await createTestApplication({
      providers: [
        onStart(() => {
          listening.push(inject(HealthServer).address !== null);
        }),
        provideHealthServer(),
      ],
    });

    expect(app.state).toBe('running');
    expect(listening).toEqual([true]);
  });
});

describe('provideObservability', () => {
  it('adds probes, metrics and tracing', async () => {
    await using app = await createTestApplication({
      providers: [provideObservability({ metrics: { path: '/prometheus' } })],
    });
    const port = app.get(HealthServer).address?.port;

    const ready = await fetch(`http://127.0.0.1:${port}/readyz`);
    const metrics = await fetch(`http://127.0.0.1:${port}/prometheus`);

    expect(ready.status).toBe(200);
    expect(metrics.status).toBe(200);
    expect(app.get(Tracer).enabled).toBe(true);
  });
});
