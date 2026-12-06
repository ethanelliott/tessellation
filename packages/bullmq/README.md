# @tessellation/bullmq

Background jobs on [BullMQ](https://docs.bullmq.io) and Redis, Valkey or
Dragonfly: injected queues, workers with dependency injection, logs, metrics
and tracing, and scheduled jobs that run once across instances. Needs Node.js
26 or later.

```sh
pnpm add @tessellation/core @tessellation/bullmq
```

```ts
export const EmailQueue = defineQueue<{ to: string; template: string }>(
  'emails',
  { defaultJobOptions: { attempts: 3 } },
);

await inject(EmailQueue).add('welcome', {
  to: user.email,
  template: 'welcome',
});

await bootstrapApplication({
  providers: [
    provideBullMQ(),
    provideWorker(
      EmailQueue,
      (job) => inject(Mailer).send(job.data.to, job.data.template),
      { concurrency: 5 },
    ),
    provideJobScheduler(ReportQueue, 'nightly-report', {
      pattern: '0 3 * * *',
    }),
    provideWorker(ReportQueue, () => inject(Reports).sendNightly()),
  ],
});
```

```yaml
bullmq:
  url: ${env:REDIS_URL}
  workers: ${env:RUN_WORKERS:-true}
```

## Queues

`defineQueue<Data, Result>(name, options)` returns an injection token for a
BullMQ `Queue`.

## Workers

`provideWorker(queue, processor, options)` processes jobs while the application
runs. The processor runs in the injection context, gets `{ signal }`, and fails
the attempt by throwing; throw `UnrecoverableError` to skip retries. Delivery
is at least once, so make processors safe to run twice.

## Scheduled jobs

`provideJobScheduler(queue, id, { pattern | every, job })` adds a job on a
cron `pattern` or an `every` interval, once per occurrence across instances.
Removing it from the code does not remove it from Redis: call
`inject(Queue).removeJobScheduler(id)` once.

## Configuration

| Setting           | Default | Meaning                                                                               |
| ----------------- | ------- | ------------------------------------------------------------------------------------- |
| `url`             |         | `redis://` or `rediss://` URL; or `host`, `port`, `username`, `password`, `db`, `tls` |
| `prefix`          | `bull`  | Prefix of every key                                                                   |
| `hashtags`        | `false` | Wrap queue names in a hashtag; needed on Dragonfly and Redis Cluster                  |
| `workers`         | `true`  | Run workers in this instance                                                          |
| `connectAttempts` | `5`     | Connection attempts on start                                                          |
| `connectTimeout`  | `5s`    | Timeout of a connection attempt and of the readiness ping                             |

On Redis, set `maxmemory-policy noeviction`. On Dragonfly, run with
`--cluster_mode=emulated --lock_on_hashtags` and set `hashtags: true`.
