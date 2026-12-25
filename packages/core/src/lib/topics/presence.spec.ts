import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Application,
  createApplication,
  definePresence,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '../../index.js';
import { provideTopicBackend } from '../../integration.js';

const Rooms = definePresence<{ name: string }>('rooms');
const Patient = definePresence<{ name: string }>('patient', { grace: '5s' });

const ada = { key: 'lobby', id: 'ada', value: { name: 'Ada' } };
const bo = { key: 'lobby', id: 'bo', value: { name: 'Bo' } };

const apps: Application[] = [];
const receivers = new Set<(topic: string, message: string) => void>();
const wire = { cut: false };

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
      'Date',
      'performance',
    ],
  });
});

afterEach(async () => {
  wire.cut = false;
  await Promise.all(apps.splice(0).map((app) => app.stop()));
  receivers.clear();
  vi.useRealTimers();
});

async function instance(
  write: (record: LogRecord) => void = vi.fn(),
): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({ topics: { backend: 'memory' } }),
      provide(LOG_SINK, { useValue: { write } }),
      provideTopicBackend('memory', () => ({
        publish: (topic, message) => {
          for (const receive of wire.cut ? [] : [...receivers]) {
            receive(topic, message);
          }
        },
        subscribe: (topic, receive) => {
          const receiver = (to: string, message: string): void => {
            if (to === topic) {
              receive(message);
            }
          };
          receivers.add(receiver);
          return () => receivers.delete(receiver);
        },
        close: () => Promise.resolve(),
      })),
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

function names(app: Application, key = 'lobby'): string[] {
  return app
    .get(Rooms)
    .members(key)
    .map(({ value }) => value.name);
}

describe('definePresence', () => {
  it('shows who is there, then who comes, changes and goes', async () => {
    const app = createApplication();
    apps.push(app);
    await app.start();
    const rooms = app.get(Rooms);
    const entry = rooms.join(ada);
    const seen: unknown[] = [];
    const everywhere = vi.fn();
    const stop = rooms.subscribe((event) => seen.push(event), { key: 'lobby' });
    rooms.subscribe(everywhere, { replay: false });
    const since = Date.now();

    const other = rooms.join(bo);
    rooms.join({ ...bo, key: 'elsewhere' });
    entry.update({ name: 'Ada L.' });
    other.leave();
    other.leave();
    other.update({ name: 'Nobody' });

    const member = { id: 'bo', value: { name: 'Bo' }, since };
    expect(seen).toEqual([
      {
        type: 'members',
        key: 'lobby',
        members: [{ id: 'ada', value: { name: 'Ada' }, since }],
      },
      { type: 'joined', key: 'lobby', member },
      {
        type: 'updated',
        key: 'lobby',
        member: { id: 'ada', value: { name: 'Ada L.' }, since },
      },
      { type: 'left', key: 'lobby', member },
    ]);
    expect(everywhere).toHaveBeenCalledTimes(4);
    expect(rooms.keys()).toEqual(['lobby', 'elsewhere']);
    stop();
    entry.leave();
    expect(seen).toHaveLength(4);
    expect(rooms.keys()).toEqual(['elsewhere']);
  });

  it('counts someone in two tabs once', async () => {
    const app = await instance();
    const rooms = app.get(Rooms);
    const seen: string[] = [];
    rooms.subscribe(({ type }) => seen.push(type), { key: 'lobby' });

    const first = rooms.join(ada);
    vi.advanceTimersByTime(1000);
    const second = rooms.join({ ...ada, value: { name: 'Ada on her phone' } });
    expect(rooms.members('lobby')).toEqual([
      {
        id: 'ada',
        value: { name: 'Ada on her phone' },
        since: Date.now() - 1000,
      },
    ]);
    second.leave();
    expect(names(app)).toEqual(['Ada']);
    first.leave();
    expect(seen).toEqual(['members', 'joined', 'updated', 'updated', 'left']);
  });

  it('forgives a short absence', async () => {
    const app = await instance();
    const patient = app.get(Patient);
    const seen: string[] = [];
    patient.subscribe(({ type }) => seen.push(type), { key: 'lobby' });

    patient.join(ada).leave();
    vi.advanceTimersByTime(4000);
    const back = patient.join(ada);
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual(['members', 'joined']);
    back.leave();
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual(['members', 'joined', 'left']);
  });

  it('logs a subscriber that fails and goes on', async () => {
    const messages: string[] = [];
    const app = await instance(({ message }) => messages.push(message));
    const rooms = app.get(Rooms);
    const seen = vi.fn();
    rooms.subscribe(() => {
      throw new Error('broken');
    });
    rooms.subscribe(() => Promise.reject(new Error('broken later')));
    rooms.subscribe(seen);
    rooms.join(ada);
    await Promise.resolve();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(
      messages.filter((message) => message === 'A presence subscriber failed'),
    ).toHaveLength(2);
  });

  it('refuses names that are not one', () => {
    expect(() => definePresence('no spaces')).toThrow('Invalid presence name');
  });
});

describe('presence across instances', () => {
  it('shares who is there, also with an instance that comes later', async () => {
    const first = await instance();
    const second = await instance();
    const entry = first.get(Rooms).join(ada);
    second.get(Rooms).join(bo);
    expect(names(first)).toEqual(['Ada', 'Bo']);
    expect(names(second)).toEqual(['Ada', 'Bo']);

    const third = await instance();
    expect(names(third)).toEqual(['Ada', 'Bo']);
    entry.update({ name: 'Ada L.' });
    expect(names(third)).toEqual(['Ada L.', 'Bo']);
    entry.leave();
    expect(names(third)).toEqual(['Bo']);
  });

  it('drops everyone on an instance that stops', async () => {
    const first = await instance();
    const second = await instance();
    first.get(Rooms).join(ada);
    first.get(Patient).join(ada);
    second.get(Rooms);
    expect(second.get(Patient).keys()).toEqual(['lobby']);
    await first.stop();
    expect(names(second)).toEqual([]);
    expect(second.get(Patient).keys()).toEqual(['lobby']);
    vi.advanceTimersByTime(5000);
    expect(second.get(Patient).keys()).toEqual([]);
  });

  it('catches up after missing messages', async () => {
    const first = await instance();
    const second = await instance();
    const gone = first.get(Rooms).join(ada);
    second.get(Rooms);
    wire.cut = true;
    gone.leave();
    first.get(Rooms).join(bo);
    expect(names(second)).toEqual(['Ada']);
    wire.cut = false;
    vi.advanceTimersByTime(10_000);
    expect(names(second)).toEqual(['Bo']);

    wire.cut = true;
    first.get(Rooms).join(ada);
    wire.cut = false;
    first.get(Rooms).join({ key: 'lobby', id: 'cy', value: { name: 'Cy' } });
    expect(names(second)).toEqual(['Bo', 'Ada', 'Cy']);
  });

  it('forgets an instance that is gone, and takes it back', async () => {
    const first = await instance();
    const second = await instance();
    first.get(Rooms).join(ada);
    expect(names(second)).toEqual(['Ada']);
    wire.cut = true;
    vi.advanceTimersByTime(30_000);
    expect(names(second)).toEqual(['Ada']);
    vi.advanceTimersByTime(10_000);
    expect(names(second)).toEqual([]);
    wire.cut = false;
    vi.advanceTimersByTime(10_000);
    expect(names(second)).toEqual(['Ada']);
  });
});
