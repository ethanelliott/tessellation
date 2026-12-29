import { defineTopic, deriveTopic, Injector } from '@tessellation/core';
import { auditTime, combineLatest, filter, map } from 'rxjs';

import { compare, fromTopic, nextTurn, table } from './harness.mjs';

const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 9);
const VALUES = 300_000;
const EVERY = 5;

const Prices = defineTopic('prices', { replay: true });
const Rates = defineTopic('rates', { replay: true });
const relevant = ({ change }) => change !== 0;
const quote = ({ amount }, rate) => ({ total: amount * rate });

const Changed = deriveTopic('changed', [Prices], {
  value: (price) =>
    relevant(price)
      ? { amount: price.amount, change: price.change }
      : undefined,
});
const Quotes = deriveTopic('quotes', [Prices, Rates], { value: quote });
const SlowQuotes = deriveTopic('slow-quotes', [Prices, Rates], {
  value: quote,
  every: EVERY,
});

const injector = Injector.create({ providers: [] });
const prices = injector.get(Prices);
const rates = injector.get(Rates);
let received = 0;
const receive = () => {
  received += 1;
};

const intoTopic = (name, connect) => () => {
  const topic = injector.get(defineTopic(name));
  const stops = [topic.subscribe(receive), connect(topic)];
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
};
const rx = (name, pipeline) =>
  intoTopic(name, (topic) => {
    const subscription = pipeline.subscribe((value) => topic.publish(value));
    return () => subscription.unsubscribe();
  });
const derived = (token) => () => injector.get(token).subscribe(receive);

const both = combineLatest([fromTopic(prices), fromTopic(rates)]).pipe(
  map(([price, rate]) => quote(price, rate)),
);

const filtered = {
  'by hand': intoTopic('hand', (topic) =>
    prices.subscribe((price) => {
      if (relevant(price)) {
        topic.publish({ amount: price.amount, change: price.change });
      }
    }),
  ),
  RxJS: rx(
    'rx-filtered',
    fromTopic(prices).pipe(
      filter(relevant),
      map(({ amount, change }) => ({ amount, change })),
    ),
  ),
  'deriveTopic()': derived(Changed),
};

async function costPerValue(connect) {
  const stop = connect();
  await nextTurn();
  const before = received;
  const started = process.cpuUsage();
  for (let i = 1; i <= VALUES; i += 1) {
    prices.publish({ amount: i, change: 1 });
    if (i % 1000 === 0) {
      await nextTurn();
    }
  }
  const { user, system } = process.cpuUsage(started);
  stop();
  if (received === before) {
    throw new Error('Nothing arrived');
  }
  if (prices.subscriberCount !== 0) {
    throw new Error('A subscriber was left behind');
  }
  return (user + system) / VALUES;
}

rates.publish(2);
prices.publish({ amount: 0, change: 1 });
const unit = { unit: 'µs of CPU per value published', digits: 2 };
table('Filter and change', unit, await compare(filtered, ROUNDS, costPerValue));
table(
  'Combine two topics',
  unit,
  await compare(
    { RxJS: rx('rx-quotes', both), 'deriveTopic()': derived(Quotes) },
    ROUNDS,
    costPerValue,
  ),
);
table(
  `Combine two topics, at most every ${EVERY} ms`,
  unit,
  await compare(
    {
      RxJS: rx('rx-slow-quotes', both.pipe(auditTime(EVERY))),
      'deriveTopic()': derived(SlowQuotes),
    },
    ROUNDS,
    costPerValue,
  ),
);
