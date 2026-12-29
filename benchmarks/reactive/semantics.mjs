import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { defineTopic, inject } from '@tessellation/core';
import { sse, stream } from '@tessellation/http';
import { auditTime, combineLatest, from, map, share, tap } from 'rxjs';

import {
  BenchRequest,
  fromTopic,
  sendTo,
  startApp,
  StreamSink,
} from './harness.mjs';

const Prices = defineTopic('prices');
const Rates = defineTopic('rates');
const ROWS = 20_000;
let waitingRows = 0;
let mostWaitingRows = 0;

async function* rows() {
  for (let i = 0; i < ROWS; i += 1) {
    if (i % 100 === 0) {
      await null;
    }
    waitingRows += 1;
    mostWaitingRows = Math.max(mostWaitingRows, waitingRows);
    yield `${i}\n`;
  }
}

async function* valuesOf(observable) {
  const queue = [];
  let wake;
  let done = false;
  const subscription = observable.subscribe({
    next: (value) => {
      queue.push(value);
      wake?.();
    },
    complete: () => {
      done = true;
      wake?.();
    },
  });
  try {
    while (!done || queue.length > 0) {
      if (queue.length > 0) {
        yield queue.shift();
      } else {
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    subscription.unsubscribe();
  }
}

const rx = (build) =>
  sse((events) => {
    const subscription = build().subscribe(sendTo(events));
    return () => subscription.unsubscribe();
  });

const { app, engine } = await startApp((r) => [
  r.get('/rx/prices', { handler: () => rx(() => fromTopic(inject(Prices))) }),
  r.get('/rx/fails', {
    handler: () =>
      rx(() =>
        fromTopic(inject(Prices)).pipe(
          map((price) => {
            if (price === 13) {
              throw new Error('unlucky');
            }
            return price;
          }),
        ),
      ),
  }),
  r.get('/rx/combined', {
    handler: () =>
      rx(() =>
        combineLatest([
          fromTopic(inject(Prices)),
          fromTopic(inject(Rates)),
        ]).pipe(
          auditTime(50),
          map(([price, rate]) => price * rate),
        ),
      ),
  }),
  r.get('/by-hand/rows', { handler: () => stream(rows()) }),
  r.get('/rx/rows', {
    handler: () => stream(valuesOf(from(rows()).pipe(map((row) => row)))),
  }),
]);
const prices = app.injector.get(Prices);
const rates = app.injector.get(Rates);
after(() => app.stop());

async function open(path) {
  const received = [];
  const sink = new StreamSink((chunk) => {
    received.push(...(/^data: (.*)$/m.exec(chunk)?.slice(1) ?? []));
    return undefined;
  });
  engine.handle(new BenchRequest(path), sink);
  await sleep(10);
  return { sink, received };
}

test('a pipeline stops when the client leaves', async () => {
  const { sink } = await open('/rx/prices');
  assert.equal(prices.subscriberCount, 1);
  sink.leave();
  await sleep(10);
  assert.equal(prices.subscriberCount, 0);
});

test('an operator that throws is an uncaught exception, and the stream goes silent', async () => {
  const { sink, received } = await open('/rx/fails');
  const uncaught = [];
  const listeners = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.once('uncaughtException', (error) => uncaught.push(error.message));
  for (const price of [12, 13, 14]) {
    prices.publish(price);
  }
  await sleep(20);
  for (const listener of listeners) {
    process.on('uncaughtException', listener);
  }
  assert.deepEqual(uncaught, ['unlucky']);
  assert.deepEqual(received, ['12']);
  assert.equal(prices.subscriberCount, 0);
  assert.equal(
    await Promise.race([sink.ended.promise, sleep(20, 'open')]),
    'open',
  );
  sink.leave();
});

test('one failure ends a shared pipeline for everyone', async () => {
  const shared = fromTopic(prices).pipe(
    tap((price) => assert.notEqual(price, 13)),
    share(),
  );
  const seen = [[], []];
  let failures = 0;
  for (const values of seen) {
    shared.subscribe({
      next: (value) => values.push(value),
      error: () => (failures += 1),
    });
  }
  for (const price of [12, 13, 14]) {
    prices.publish(price);
  }
  assert.deepEqual(seen, [[12], [12]]);
  assert.equal(failures, 2);
});

test('combines two topics, at most once every 50 ms', async () => {
  const { sink, received } = await open('/rx/combined');
  rates.publish(2);
  for (let price = 1; price <= 40; price += 1) {
    prices.publish(price);
  }
  await sleep(80);
  assert.deepEqual(received, ['80']);
  sink.leave();
});

test('from(topic.watch()) keeps its subscription after unsubscribe', async () => {
  const subscription = from(prices.watch()).subscribe();
  await sleep(5);
  subscription.unsubscribe();
  await sleep(20);
  assert.equal(prices.subscriberCount, 1);
  prices.publish(1);
  await sleep(5);
  assert.equal(prices.subscriberCount, 0);
});

test('an Observable does not wait for a slow client', async () => {
  const most = {};
  for (const path of ['/by-hand/rows', '/rx/rows']) {
    waitingRows = 0;
    mostWaitingRows = 0;
    const sink = new StreamSink(() => {
      waitingRows -= 1;
      return new Promise((resolve) => {
        setImmediate(resolve);
      });
    });
    engine.handle(new BenchRequest(path), sink);
    await sink.ended.promise;
    most[path] = mostWaitingRows;
  }
  console.log('most rows in memory', most);
  assert.ok(most['/by-hand/rows'] <= 2);
  assert.ok(most['/rx/rows'] > ROWS / 2);
});
