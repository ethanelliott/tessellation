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
    provideWorker({
      queue: EmailQueue,
      run: ({ data }) => inject(Mailer).send(data.to, data.template),
      concurrency: 5,
    }),
    provideJob({
      name: 'nightly-report',
      schedule: { cron: '0 3 * * *' },
      run: () => inject(Reports).sendNightly(),
    }),
  ],
});
```

```yaml
bullmq:
  url: ${env:REDIS_URL}
  workers: ${env:RUN_WORKERS:-true}
jobs:
  backend: bullmq
```

## Queues

`defineQueue<Data, Result>(name, options)` returns an injection token for a
BullMQ `Queue`.

## Workers

`provideWorker({ queue, run, ...options })` processes a queue's jobs while
the application runs. The options are BullMQ's per-worker options, such as
`concurrency`.

- `run` runs in the injection context. It gets the job's `data`, `id`,
  `name`, `attempt` (1 first), a `signal`, and the BullMQ `job` itself for
  progress updates.
- Throw to fail the attempt; throw `UnrecoverableError` to skip retries.
- Delivery is at least once, so make `run` safe to run twice.

## Scheduled jobs

Scheduled jobs use core's `provideJob()`. `provideBullMQ()` provides the
`bullmq` job backend; set `jobs.backend: bullmq` and each occurrence runs once,
on one instance that runs workers, instead of on every instance. Job
schedules live in the `scheduled-jobs` queue. An instance that starts removes
the schedules of jobs it does not schedule, so a job deleted from the code
stops running after the next deploy.

## Topics

`provideBullMQ()` also provides the `redis` topic backend. With
`topics.backend: redis`, the values published to a core `defineTopic()` topic
reach its subscribers on every instance, through Redis pub/sub, on channels
under `bullmq.prefix`.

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
