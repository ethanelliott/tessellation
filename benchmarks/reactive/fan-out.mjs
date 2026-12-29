import {
  defineTopic,
  deriveTopic,
  inject,
  InjectionToken,
} from '@tessellation/core';
import { sse } from '@tessellation/http';
import { filter, map, scan, share } from 'rxjs';

import {
  BenchRequest,
  compare,
  fromTopic,
  nextTurn,
  sendTo,
  startApp,
  StreamSink,
  table,
} from './harness.mjs';

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 7);
const EVENTS = 50_000;
const CPU = { unit: 'µs of CPU per event and client', digits: 2 };

const Prices = defineTopic('prices');
const Shown = defineTopic('shown');
const relevant = ({ change }) => change !== 0;
const shown = ({ symbol, price, change }) => ({ symbol, price, change });
const DerivedPrices = deriveTopic('derived-prices', [Prices], {
  value: (value) => (relevant(value) ? shown(value) : undefined),
});
const encodeShown = (value) => JSON.stringify(shown(value));

const shownPrices = (topic) =>
  fromTopic(topic).pipe(filter(relevant), map(shown));
const SharedPrices = new InjectionToken('SharedPrices', {
  factory: () => shownPrices(inject(Prices)).pipe(share()),
});

const sumRoutes = (r) => [
  r.get('/by-hand-sum', {
    handler: () =>
      sse((events) => {
        let total = 0;
        return inject(Prices).subscribe((value) => {
          if (relevant(value)) {
            total += value.change;
            events.send({ event: 'total', data: total });
          }
        });
      }),
  }),
  r.get('/rx-sum', {
    handler: () =>
      sse((events) => {
        const subscription = fromTopic(inject(Prices))
          .pipe(
            filter(relevant),
            scan((total, { change }) => total + change, 0),
          )
          .subscribe(sendTo(events, 'total'));
        return () => subscription.unsubscribe();
      }),
  }),
];

const { app, engine } = await startApp((r) => [
  r.get('/native', {
    handler: () =>
      sse((events) =>
        events.subscribe(inject(Prices), {
          event: 'price',
          filter: relevant,
          encode: encodeShown,
        }),
      ),
  }),
  r.get('/rx-each', {
    handler: () =>
      sse((events) => {
        const subscription = shownPrices(inject(Prices)).subscribe(
          sendTo(events, 'price'),
        );
        return () => subscription.unsubscribe();
      }),
  }),
  r.get('/rx-shared', {
    handler: () =>
      sse((events) => {
        const subscription = inject(SharedPrices).subscribe(
          sendTo(events, 'price'),
        );
        return () => subscription.unsubscribe();
      }),
  }),
  ...['/topic', '/rx-topic'].map((path) =>
    r.get(path, {
      handler: () =>
        sse((events) => events.subscribe(inject(Shown), { event: 'price' })),
    }),
  ),
  r.get('/derived', {
    handler: () =>
      sse((events) =>
        events.subscribe(inject(DerivedPrices), { event: 'price' }),
      ),
  }),
  ...sumRoutes(r),
]);
const prices = app.injector.get(Prices);
const shownTopic = app.injector.get(Shown);
let sequence = 0;
const nextPrice = () => {
  sequence += 1;
  return {
    symbol: 'ACME',
    price: 100 + (sequence % 10),
    change: 1,
    venue: 'XNYS',
    sequence,
  };
};

const feeders = {
  topic: () =>
    prices.subscribe((value) => {
      if (relevant(value)) {
        shownTopic.publish(shown(value));
      }
    }),
  'rx-topic': () => {
    const pipeline = shownPrices(prices).subscribe((value) =>
      shownTopic.publish(value),
    );
    return () => pipeline.unsubscribe();
  },
};

async function costPerEvent(path, clients) {
  let chunks = 0;
  const sinks = Array.from({ length: clients }, () => {
    const sink = new StreamSink(() => {
      chunks += 1;
      return undefined;
    });
    engine.handle(new BenchRequest(`/${path}`), sink);
    return sink;
  });
  const stopFeeding = feeders[path]?.();
  while (chunks < clients) {
    await nextTurn();
  }
  const batch = Math.min(100, EVENTS / clients);
  const batches = EVENTS / clients / batch;
  const before = chunks;
  const started = process.cpuUsage();
  for (let sent = 1; sent <= batches; sent += 1) {
    for (let i = 0; i < batch; i += 1) {
      prices.publish(nextPrice());
    }
    while (chunks < before + sent * batch * clients) {
      await nextTurn();
    }
  }
  const { user, system } = process.cpuUsage(started);
  for (const sink of sinks) {
    sink.leave();
  }
  stopFeeding?.();
  await nextTurn();
  if (prices.subscriberCount !== 0 || shownTopic.subscriberCount !== 0) {
    throw new Error(`/${path} left subscribers behind`);
  }
  return (user + system) / EVENTS;
}

for (const clients of [1, 100, 1000]) {
  table(
    `The same events for ${clients} client${clients === 1 ? '' : 's'}`,
    CPU,
    await compare(
      {
        'events.subscribe()': 'native',
        'Rx pipeline for each client': 'rx-each',
        'Rx pipeline shared with share()': 'rx-shared',
        'by hand into a second topic': 'topic',
        'Rx pipeline into a second topic': 'rx-topic',
        'deriveTopic()': 'derived',
      },
      ROUNDS,
      (path) => costPerEvent(path, clients),
    ),
  );
}
table(
  'Different events for each of 100 clients',
  CPU,
  await compare(
    { 'by hand': 'by-hand-sum', 'Rx pipeline for each client': 'rx-sum' },
    ROUNDS,
    (path) => costPerEvent(path, 100),
  ),
);
await app.stop();
