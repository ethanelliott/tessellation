import { setTimeout as sleep } from 'node:timers/promises';

import { defineTopic, inject } from '@tessellation/core';
import { sse } from '@tessellation/http';
import {
  combineLatest,
  distinctUntilChanged,
  filter,
  map,
  switchMap,
} from 'rxjs';

import {
  BenchRequest,
  fromTopic,
  sendTo,
  startApp,
  StreamSink,
  table,
} from './harness.mjs';

const CLIENTS = 3000;
const Prices = defineTopic('prices', { replay: true });
const Rates = defineTopic('rates', { replay: true });

const rxRoute = (r, path, build) =>
  r.get(path, {
    handler: () =>
      sse((events) => {
        const subscription = build(
          fromTopic(inject(Prices)),
          fromTopic(inject(Rates)),
        ).subscribe(sendTo(events));
        return () => subscription.unsubscribe();
      }),
  });

const { app, engine } = await startApp((r) => [
  r.get('/native', {
    handler: () => sse((events) => events.subscribe(inject(Prices))),
  }),
  rxRoute(r, '/rx-two', (prices) =>
    prices.pipe(
      filter(Boolean),
      map((value) => value),
    ),
  ),
  rxRoute(r, '/rx-five', (prices, rates) =>
    combineLatest([prices, rates]).pipe(
      map(([price, rate]) => price * rate),
      distinctUntilChanged(),
      switchMap((value) => [value]),
    ),
  ),
]);
app.injector.get(Prices).publish(1);
app.injector.get(Rates).publish(2);

async function heap() {
  await sleep(20);
  globalThis.gc();
  await sleep(20);
  globalThis.gc();
  return process.memoryUsage().heapUsed;
}

async function perStream(path) {
  const before = await heap();
  const sinks = Array.from({ length: CLIENTS }, () => {
    const sink = new StreamSink(() => undefined);
    engine.handle(new BenchRequest(path), sink);
    return sink;
  });
  const open = await heap();
  for (const sink of sinks) {
    sink.leave();
  }
  await sleep(20);
  if (app.injector.get(Prices).subscriberCount !== 0) {
    throw new Error(`${path} left subscribers behind`);
  }
  return (open - before) / CLIENTS / 1024;
}

const results = {};
for (const [name, path] of [
  ['events.subscribe()', '/native'],
  ['Rx: filter, map', '/rx-two'],
  ['Rx: combineLatest and three more', '/rx-five'],
]) {
  await perStream(path);
  const values = [];
  for (let i = 0; i < 3; i += 1) {
    values.push(await perStream(path));
  }
  const [low, median, high] = values.toSorted((a, b) => a - b);
  results[name] = { median, low, high };
}
table(
  `Memory of an open stream, of ${CLIENTS}`,
  { unit: 'KB', digits: 1 },
  results,
);
await app.stop();
