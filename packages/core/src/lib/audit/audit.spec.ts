import { afterEach, describe, expect, it } from 'vitest';

import {
  type Application,
  audit,
  type AuditEvent,
  createApplication,
  currentActor,
  LOG_SINK,
  type LogRecord,
  provide,
  provideAudit,
  type Provider,
  runInInjectionContext,
  withActor,
  withLogFields,
} from '../../index.js';

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(...providers: Provider[]): Promise<Application> {
  const app = createApplication({ providers });
  apps.push(app);
  await app.start();
  return app;
}

describe('audit()', () => {
  it('records who did what, to what and in which request', async () => {
    const events: AuditEvent[] = [];
    const app = await start(
      provideAudit(() => ({
        write: (event) => {
          events.push(event);
          return Promise.resolve();
        },
      })),
    );

    await runInInjectionContext(app.injector, async () => {
      await audit('app.checked');
      await withLogFields({ requestId: 'r-1' }, () =>
        withActor({ id: 'ada', kind: 'session' }, async () => {
          expect(currentActor()).toEqual({ id: 'ada', kind: 'session' });
          await audit('order.refunded', {
            target: { type: 'order', id: '7' },
            details: { amount: 5 },
          });
          await audit('user.signed-in', {
            actor: { id: 'bo', kind: 'session' },
          });
        }),
      );
    });

    expect(events).toMatchObject([
      {
        id: expect.stringMatching(/^[\da-f-]{36}$/),
        at: expect.any(Date),
        action: 'app.checked',
        actor: undefined,
        target: undefined,
        details: {},
        requestId: undefined,
      },
      {
        action: 'order.refunded',
        actor: { id: 'ada', kind: 'session' },
        target: { type: 'order', id: '7' },
        details: { amount: 5 },
        requestId: 'r-1',
      },
      { action: 'user.signed-in', actor: { id: 'bo', kind: 'session' } },
    ]);
    expect(currentActor()).toBeUndefined();
  });

  it('fails when the record cannot be kept', async () => {
    const app = await start(
      provideAudit(() => ({ write: () => Promise.reject(new Error('full')) })),
    );
    await expect(
      runInInjectionContext(app.injector, () => audit('order.refunded')),
    ).rejects.toThrow('full');
  });

  it('goes to the log without a store', async () => {
    const logs: LogRecord[] = [];
    const app = await start(
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    );
    await runInInjectionContext(app.injector, () =>
      audit('order.refunded', { target: { type: 'order', id: '7' } }),
    );
    expect(
      logs.find((record) => record.message === 'order.refunded'),
    ).toMatchObject({ fields: { target: { type: 'order', id: '7' } } });
  });
});
