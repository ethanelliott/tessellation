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
- On shutdown the `signal` aborts and active jobs are awaited. A job that
  passes it on and stops goes back to the queue for another worker, without
  using up an attempt; one that ignores it can finish.
- Throw to fail the attempt; throw `UnrecoverableError` to skip retries.
- Delivery is at least once, so make `run` safe to run twice.

## Scheduled jobs

Scheduled jobs use core's `provideJob()`. `provideBullMQ()` provides the
`bullmq` job backend; set `jobs.backend: bullmq` and each occurrence runs once,
on one instance that runs workers, instead of on every instance. Job schedules live
in the queue `scheduled-jobs-<application.name>`. An instance that starts removes the
schedules of jobs it does not schedule, so a job deleted from the code stops running
after the next deploy.

Every instance of one application must share this queue, and no other
application may, or they take each other's runs:

- Applications that share a Redis and a `bullmq.prefix` each need their own
  `application.name`. It is `app` unless set.
- Where processes of one application have different names, such as `shop-web`
  and `shop-worker`, set the same `bullmq.jobsQueue` in each.

An application leaves the schedules of others alone when it finds any in its
queue, and warns on start. Queues made with `defineQueue()` are shared by
everything under one prefix.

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
| `jobsQueue`       |         | Queue of scheduled jobs; `scheduled-jobs-<application.name>` unless set               |
| `workers`         | `true`  | Run workers in this instance                                                          |
| `connectAttempts` | `5`     | Connection attempts on start                                                          |
| `connectTimeout`  | `5s`    | Timeout of a connection attempt and of the readiness ping                             |

On Redis, set `maxmemory-policy noeviction`. On Dragonfly, run with
`--cluster_mode=emulated --lock_on_hashtags` and set `hashtags: true`.

## Observability

With `provideMetrics()`: `queue_job_duration_seconds`, by queue and outcome, and
`queue_jobs`, by queue and state. With `provideTracing()`: a span per job, which continues the trace of the code
that added it. The readiness check `redis` pings the connection.
