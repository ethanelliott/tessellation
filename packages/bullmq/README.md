# @tessellation/bullmq

Background jobs for Tessellation, on [BullMQ](https://docs.bullmq.io) and
Redis, Valkey or Dragonfly: queues you inject, workers that run with
dependency injection, logs, metrics and tracing, scheduled jobs that run once
however many instances you deploy, a readiness check and graceful shutdown.

```sh
pnpm add @tessellation/core @tessellation/bullmq
```

Needs Node.js 26 or later.

```ts
import { inject } from '@tessellation/core';
import {
  defineQueue,
  provideBullMQ,
  provideJobScheduler,
  provideWorker,
} from '@tessellation/bullmq';

// Define a queue once; inject it wherever jobs are added.
export const EmailQueue = defineQueue<{ to: string; template: string }>(
  'emails',
  {
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    },
  },
);

await inject(EmailQueue).add('welcome', {
  to: user.email,
  template: 'welcome',
});

await bootstrapApplication({
  providers: [
    provideBullMQ(),
    // Process the queue: runs in the injection context, like a route handler.
    provideWorker(
      EmailQueue,
      async (job) => {
        await inject(Mailer).send(job.data.to, job.data.template);
      },
      { concurrency: 5 },
    ),
    // Add a job every night at 3:00, once across all instances.
    provideJobScheduler(ReportQueue, 'nightly-report', {
      pattern: '0 3 * * *',
    }),
    provideWorker(ReportQueue, () => inject(Reports).sendNightly()),
  ],
});
```

```yaml
bullmq:
  url: ${env:REDIS_URL} # or host / port / username / password / db / tls
  workers: ${env:RUN_WORKERS:-true}
```

## Queues

`defineQueue<Data, Result>(name, options)` returns an injection token for a
BullMQ `Queue`, created on first use and closed on shutdown. Everything
BullMQ's queue offers is there: `add`, `addBulk`, delayed and prioritized
jobs, `getJobCounts`, `pause`, and so on. Jobs are serialized as JSON.

## Workers

`provideWorker(queue, processor, options)` starts a worker with the
application and stops it on shutdown. The processor:

- runs in the injection context: call `inject()` before the first `await`;
- logs with `queue`, `jobId`, `jobName` and `attempt` on every record,
  including your own;
- runs in a `queue process <queue>` span that continues the trace of the code
  that added the job (adding a job records a `queue add <queue>` span);
- records `queue_job_duration_seconds{queue,outcome}` when metrics are on;
- gets `{ signal }`, aborted when the job is cancelled.

Throwing fails the attempt. BullMQ retries it while `attempts` allow, unless
the error is an `UnrecoverableError`. Retried failures log a warning, final
ones an error.

Options: `concurrency`, `limiter`, `lockDuration`, `stalledInterval`,
`maxStalledCount`, `removeOnComplete` and `removeOnFail`, as in BullMQ.

Set `bullmq.workers: false` on instances that should only add jobs, such as
an API tier separate from a worker tier.

**Delivery is at least once.** If a worker's process dies or it loses the
job's lock (for example, an event loop blocked for longer than
`lockDuration`), BullMQ hands the job to another worker. Make processors safe
to run twice.

## Scheduled jobs

`provideJobScheduler(queue, id, schedule, template)` adds a job on a cron
`pattern` (UTC unless `tz` is set) or `every` interval (`'30s'`, `'5m'`).
Every instance registers the scheduler on start, and BullMQ keeps one per
`id`, so each occurrence produces a single job however many instances run.

Removing a scheduler from the code does not remove it from Redis. Remove it
once with `inject(Queue).removeJobScheduler(id)`.

## Metrics

With `provideMetrics()`, workers record `queue_job_duration_seconds{queue,outcome}`,
and each scrape reports `queue_jobs{queue,state}`: the jobs waiting, active,
delayed, prioritized, failed and completed in every queue this instance adds
to or works on. Those counts are the same on every instance, so aggregate
them with `max`, not `sum`.

## Lifecycle

`provideBullMQ()` connects on start (retrying `connectAttempts` times, for a
server that is still starting), adds a `redis` readiness check, and on
shutdown stops workers (waiting for active jobs), then closes queues and the
connection. A job still running when the process exits is retried elsewhere
once BullMQ notices it stalled.

## Configuration

| Setting           | Default | Meaning                                                                               |
| ----------------- | ------- | ------------------------------------------------------------------------------------- |
| `url`             |         | `redis://` or `rediss://` URL; or `host`, `port`, `username`, `password`, `db`, `tls` |
| `prefix`          | `bull`  | Prefix of every key                                                                   |
| `hashtags`        | `false` | Wrap queue names in a hashtag (`{emails}`); needed on Dragonfly and Redis Cluster     |
| `workers`         | `true`  | Run workers in this instance                                                          |
| `connectAttempts` | `5`     | Connection attempts on start                                                          |
| `connectTimeout`  | `5s`    | Timeout of a connection attempt and of the readiness ping                             |

Settings in the `bullmq` config section override the options passed to
`provideBullMQ()`.

## Servers

- **Redis 6.2 or later**, or Valkey. Set `maxmemory-policy noeviction`, so
  Redis never evicts queue data, and enable AOF persistence.
- **Dragonfly**: run it with `--cluster_mode=emulated --lock_on_hashtags`, and
  set `hashtags: true`. Each queue gets its own hashtag, so queues spread
  across Dragonfly's threads.

The tests run on Redis 8 and on Dragonfly 2.1.
