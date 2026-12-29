# Reactive benchmarks

Measures what RxJS costs in routes and event streams, and what it changes, next to
`deriveTopic()`. Tessellation has no RxJS support of its own. These use it from the
outside.

```sh
bun nx bench reactive-benchmarks
bun nx test reactive-benchmarks
```

## Results

RxJS 7.8.2 on Node.js 26.15.1, in December 2026, on a cloud server with 4 cores.
Medians, in process and without a network, which would make the differences
smaller. Single runs differ by 20% or more, so small differences mean nothing.

| Route handler                       | Requests/s |
| ----------------------------------- | ---------: |
| Async function                      |    174,400 |
| Observable of a promise             |    162,400 |
| Two loads with `Promise.all`        |    148,900 |
| Two loads with `forkJoin` and `map` |    112,100 |

| CPU per value, into a topic     | By hand |    RxJS | `deriveTopic()` |
| ------------------------------- | ------: | ------: | --------------: |
| Filter and change               | 0.49 µs | 0.55 µs |         0.78 µs |
| Combine two topics              |         | 0.62 µs |         0.79 µs |
| Combine two, at most every 5 ms |         | 0.36 µs |         0.49 µs |

| CPU per event and client          | 1 client | 100 clients | 1000 clients |
| --------------------------------- | -------: | ----------: | -----------: |
| `events.subscribe()`              |   3.6 µs |      2.3 µs |       4.7 µs |
| Rx pipeline for each client       |   3.0 µs |      2.5 µs |       6.8 µs |
| Rx pipeline shared with `share()` |   3.4 µs |      2.1 µs |       4.8 µs |
| By hand into a second topic       |   4.8 µs |      1.6 µs |       3.2 µs |
| Rx pipeline into a second topic   |   5.2 µs |      1.6 µs |       3.0 µs |
| `deriveTopic()`                   |   5.7 µs |      1.6 µs |       3.0 µs |

| Memory of an open stream         |   KB |
| -------------------------------- | ---: |
| `events.subscribe()`             | 10.1 |
| Rx: `filter`, `map`              | 11.9 |
| Rx: `combineLatest` and 3 others | 14.9 |

- `deriveTopic()` takes about 0.2 µs more for each value than RxJS, because it runs
  outside the request that publishes. With many clients that disappears.
- A pipeline that every client shares should publish into a topic, which encodes
  each value once. With `share()`, each client encodes it again.
- An Observable does not wait for a slow client. Of 20,000 rows, 19,999 were in
  memory at once, and 1 with an async iterable.
- An operator that throws, without an `error` handler, is an uncaught exception,
  which shuts the application down. A topic only logs it.
- `from(topic.watch())` stays subscribed after `unsubscribe()`, until the next
  value. Wrap `topic.subscribe()` in a `new Observable()` instead.
- RxJS 9, in beta, has neither `.pipe()` nor `Subscription`, so an API built on
  those of RxJS 7 would break with it.
