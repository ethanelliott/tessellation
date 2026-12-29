import { createApplication, provideConfigValues } from '@tessellation/core';
import {
  HttpRequest,
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
} from '@tessellation/http';
import { Observable } from 'rxjs';

export function fromTopic(topic, options) {
  return new Observable((subscriber) =>
    topic.subscribe((value) => subscriber.next(value), options),
  );
}

export function sendTo(events, event) {
  return {
    next: (data) => events.send({ event, data }),
    complete: () => events.close(),
  };
}

export async function startApp(build, providers = []) {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { transport: 'none', docs: { enabled: false } },
        logging: { level: 'fatal' },
      }),
      provideRoutes(routes('/', build)),
      provideHttp(),
      ...providers,
    ],
  });
  await app.start();
  return { app, engine: app.injector.get(HttpServer).engine };
}

const HEADERS = { host: 'localhost', 'user-agent': 'bench', accept: '*/*' };

export class BenchRequest extends HttpRequest {
  method = 'GET';
  queryString = '';
  remoteAddress = '127.0.0.1';
  constructor(path, headers = HEADERS) {
    super();
    this.path = path;
    this.headers = headers;
  }
  body() {
    return Promise.resolve(new Uint8Array(0));
  }
}

export class ReplySink {
  aborted = false;
  constructor(done) {
    this.done = done;
  }
  onAbort() {
    return undefined;
  }
  send({ status }) {
    if (status !== 200) {
      throw new Error(`Unexpected status ${status}`);
    }
    queueMicrotask(this.done);
  }
}

export class StreamSink {
  aborted = false;
  ended = Promise.withResolvers();
  constructor(write) {
    this.write = write;
  }
  handlers = [];
  onAbort(handler) {
    this.handlers.push(handler);
  }
  leave() {
    this.aborted = true;
    for (const handler of this.handlers) {
      handler();
    }
  }
  send({ status }) {
    throw new Error(`Expected a stream, not ${status}`);
  }
  stream() {
    return {
      write: this.write,
      end: () => this.ended.resolve('ended'),
      destroy: () => this.ended.resolve('destroyed'),
    };
  }
}

export const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function summary(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    low: sorted[0],
    high: sorted.at(-1),
  };
}

export async function compare(variants, rounds, measure) {
  const names = Object.keys(variants);
  const results = Object.fromEntries(names.map((name) => [name, []]));
  for (let round = -1; round < rounds; round += 1) {
    const shift = Math.max(round, 0) % names.length;
    const order = [...names.slice(shift), ...names.slice(0, shift)];
    for (const name of order) {
      const value = await measure(variants[name], name);
      if (round >= 0) {
        results[name].push(value);
      }
    }
  }
  return Object.fromEntries(
    names.map((name) => [name, summary(results[name])]),
  );
}

export function table(title, { unit, digits = 0 }, results) {
  const format = (value) =>
    value.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  const base = Object.values(results)[0].median;
  console.log(`\n${title} (${unit})`);
  for (const [name, { median, low, high }] of Object.entries(results)) {
    console.log(
      `  ${name.padEnd(38)} ${format(median).padStart(10)}   ${`${format(low)}–${format(high)}`.padStart(20)}   ${(median / base).toFixed(2)}x`,
    );
  }
}
