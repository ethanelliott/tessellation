import { describe, expect, it } from 'vitest';

import {
  defineTopic,
  Injector,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideMetrics,
  TopicOverflowError,
} from '../../index.js';

interface Reading {
  readonly strap: string;
  readonly bpm: number;
}

function setup(): { injector: Injector; logs: LogRecord[] } {
  const logs: LogRecord[] = [];
  const injector = Injector.create({
    providers: [
      provideConfigValues({ metrics: { processMetrics: false } }),
      provideMetrics(),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
  return { injector, logs };
}

const Messages = defineTopic<string>('messages');
const Readings = defineTopic<Reading, string>('readings', {
  replay: true,
  key: (reading) => reading.strap,
});

describe('Topic', () => {
  it('delivers values to subscribers until they unsubscribe', () => {
    const { injector } = setup();
    const topic = injector.get(Messages);
    const first: string[] = [];
    const second: string[] = [];

    const stopFirst = topic.subscribe((message) => first.push(message));
    topic.subscribe((message) => second.push(message));
    expect(topic.publish('a')).toBe(2);
    stopFirst();
    stopFirst();
    expect(topic.publish('b')).toBe(1);

    expect(first).toEqual(['a']);
    expect(second).toEqual(['a', 'b']);
    expect(topic.subscriberCount).toBe(1);
  });

  it('is one topic per application', () => {
    const { injector } = setup();
    expect(injector.get(Messages)).toBe(injector.get(Messages));
    expect(setup().injector.get(Messages)).not.toBe(injector.get(Messages));
  });

  it('does not replay unless asked', () => {
    const { injector } = setup();
    const topic = injector.get(Messages);
    topic.publish('before');
    const received: string[] = [];

    topic.subscribe((message) => received.push(message));

    expect(received).toEqual([]);
    expect(topic.latest()).toBeUndefined();
  });

  it('replays the latest value per key, and filters by key', () => {
    const { injector } = setup();
    const topic = injector.get(Readings);
    topic.publish({ strap: 'a', bpm: 60 });
    topic.publish({ strap: 'a', bpm: 61 });
    topic.publish({ strap: 'b', bpm: 90 });
    const strapA: number[] = [];
    const every: number[] = [];
    const live: number[] = [];

    topic.subscribe((reading) => strapA.push(reading.bpm), { key: 'a' });
    topic.subscribe((reading) => every.push(reading.bpm));
    topic.subscribe((reading) => live.push(reading.bpm), { replay: false });
    topic.publish({ strap: 'b', bpm: 91 });
    topic.publish({ strap: 'a', bpm: 62 });

    expect(strapA).toEqual([61, 62]);
    expect(every).toEqual([61, 90, 91, 62]);
    expect(live).toEqual([91, 62]);
    expect(topic.latest('b')).toEqual({ strap: 'b', bpm: 91 });

    topic.forget('b');
    expect(topic.latest('b')).toBeUndefined();
    topic.forget();
    expect(topic.latest('a')).toBeUndefined();
  });

  it('logs a failing subscriber and still delivers to the rest', async () => {
    const { injector, logs } = setup();
    const topic = injector.get(Messages);
    const received: string[] = [];

    topic.subscribe(() => {
      throw new Error('sync');
    });
    topic.subscribe(async () => Promise.reject(new Error('async')));
    topic.subscribe((message) => received.push(message));
    topic.publish('hello');
    await new Promise((resolve) => setImmediate(resolve));

    expect(received).toEqual(['hello']);
    expect(
      logs.map((log) => [log.level, log.message, log.fields['topic']]),
    ).toEqual([
      ['error', 'A topic subscriber failed', 'messages'],
      ['error', 'A topic subscriber failed', 'messages'],
    ]);
  });

  it('can be watched as an async iterable', async () => {
    const { injector } = setup();
    const topic = injector.get(Readings);
    topic.publish({ strap: 'a', bpm: 60 });
    const controller = new AbortController();
    const seen: number[] = [];

    const watching = (async () => {
      for await (const reading of topic.watch({
        key: 'a',
        signal: controller.signal,
      })) {
        seen.push(reading.bpm);
        if (seen.length === 2) {
          controller.abort();
        }
      }
    })();
    topic.publish({ strap: 'b', bpm: 99 });
    topic.publish({ strap: 'a', bpm: 61 });
    await watching;

    expect(seen).toEqual([60, 61]);
    expect(topic.subscriberCount).toBe(0);
  });

  it('stops a watcher that falls too far behind', async () => {
    const { injector } = setup();
    const topic = injector.get(Messages);
    const iterator = topic.watch({ buffer: 2 });
    const first = iterator.next();

    for (const message of ['a', 'b', 'c', 'd']) {
      topic.publish(message);
    }

    await expect(first).resolves.toEqual({ value: 'a', done: false });
    await expect(iterator.next()).resolves.toEqual({ value: 'b', done: false });
    await expect(iterator.next()).rejects.toThrow(TopicOverflowError);
    expect(topic.subscriberCount).toBe(0);
  });

  it('counts subscribers and messages', async () => {
    const { injector } = setup();
    const topic = injector.get(Messages);
    topic.subscribe(() => undefined);
    topic.publish('a');

    const metrics = await injector.get(MetricsRegistry).render();
    expect(metrics).toContain('topic_subscribers{topic="messages"} 1');
    expect(metrics).toContain('topic_messages_total{topic="messages"} 1');
  });

  it('refuses invalid names and buffers', async () => {
    expect(() => defineTopic('two words')).toThrow(
      'Invalid topic name "two words"',
    );
    const topic = setup().injector.get(Messages);
    await expect(topic.watch({ buffer: 0 }).next()).rejects.toThrow(
      'needs a watch buffer of at least 1',
    );
  });
});
