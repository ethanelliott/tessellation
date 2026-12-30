import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

import { currentSignal } from '../async/interruptible.js';
import {
  type ConfigValues,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import { integer } from '../config/numeric-settings.js';
import {
  type Duration,
  duration,
  toMilliseconds,
} from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { Thread, type ThreadWork } from './thread.js';

/** The `threads` config section. */
export const ThreadsConfig = defineConfig(
  'threads',
  {
    /** The most threads to run tasks on. Defaults to one less than the machine's cores. */
    max: integer(1, 1024),
    /** How many tasks may wait for a thread before more fail at once. */
    queue: integer(0, 10_000_000).default(1000),
    /** How long a thread without work stays. */
    idleTimeout: duration().default('30s'),
  },
  { registeredBy: 'provideThreads()' },
);

/** A task that `defineThreadTask()` defined. */
export class ThreadTask<Input, Output> {
  declare readonly phantom: (input: Input) => Output;

  constructor(
    readonly name: string,
    readonly url: URL,
  ) {}
}

type TaskFunction = (input: never) => unknown;

/** Options of `Threads.run()`. */
export interface ThreadOptions {
  /** Ends the task, together with its thread. */
  signal?: AbortSignal;
  /** How long the task may take, waiting included, before it is ended. */
  timeout?: Duration;
  /** Buffers of the input to hand over rather than copy. They can't be used here afterwards. */
  transfer?: readonly ArrayBuffer[];
}

/** Too many tasks were waiting for a thread: more than `threads.queue`. */
export class ThreadsBusyError extends Error {
  override readonly name = 'ThreadsBusyError';
}

interface Waiting {
  readonly resolve: (thread: Thread) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Runs functions that keep the processor busy on other threads, so that the
 * application goes on answering. Needs `provideThreads()`.
 *
 * ```ts
 * const thumbnail = await inject(Threads).run(resizeImage, { image, width: 200 });
 * ```
 */
export class Threads implements AsyncDisposable {
  private readonly settings = inject(ThreadsConfig);
  private readonly max =
    this.settings.max ?? Math.max(1, availableParallelism() - 1);
  private readonly threads = new Set<Thread>();
  private readonly idle = new Map<Thread, NodeJS.Timeout>();
  private readonly waiting = new Set<Waiting>();
  private readonly duration = inject(MetricsRegistry).histogram(
    'thread_task_duration_seconds',
    'Time a task ran on its thread, in seconds.',
    { labels: ['task', 'outcome'], unit: 's' },
  );
  private closed = false;

  constructor() {
    inject(MetricsRegistry).gauge(
      'thread_tasks_waiting',
      'Tasks waiting for a thread.',
      { collect: (metric) => metric.set(this.waiting.size) },
    );
  }

  /** Runs a task with `input`, once a thread is free. The input and the result are copied, as `structuredClone()` does. */
  async run<Input, Output>(
    task: ThreadTask<Input, Output>,
    input: Input,
    options: ThreadOptions = {},
  ): Promise<Awaited<Output>> {
    const signal = signalOf(options);
    signal?.throwIfAborted();
    const thread = await this.take(signal);
    const startedAt = performance.now();
    let outcome = 'failure';
    try {
      const work: ThreadWork = {
        url: task.url.href,
        name: task.name,
        input,
        transfer: options.transfer ?? [],
        signal,
      };
      const value = await thread.run(work);
      outcome = 'success';
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- defineThreadTask() is given the type of the function that made it.
      return value as Awaited<Output>;
    } finally {
      this.duration.observe((performance.now() - startedAt) / 1000, {
        task: task.name,
        outcome,
      });
      this.free(thread);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.closed = true;
    for (const { reject } of this.waiting) {
      reject(new Error('The application is stopping.'));
    }
    this.waiting.clear();
    for (const timer of this.idle.values()) {
      clearTimeout(timer);
    }
    await Promise.all([...this.threads].map((thread) => thread.stop()));
  }

  private async take(signal: AbortSignal | undefined): Promise<Thread> {
    if (this.closed) {
      throw new Error('The application is stopping.');
    }
    const thread = this.idleThread() ?? this.newThread();
    if (thread !== undefined) {
      return thread;
    }
    if (this.waiting.size >= this.settings.queue) {
      throw new ThreadsBusyError(
        `All ${this.max} threads are busy, and ${this.waiting.size} tasks are waiting.`,
      );
    }
    const { promise, resolve, reject } = Promise.withResolvers<Thread>();
    const turn = { resolve, reject };
    const abort = (): void => {
      this.waiting.delete(turn);
      reject(signal?.reason);
    };
    this.waiting.add(turn);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return await promise;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  private idleThread(): Thread | undefined {
    const newest = [...this.idle].at(-1);
    if (newest === undefined) {
      return undefined;
    }
    const [thread, timer] = newest;
    clearTimeout(timer);
    this.idle.delete(thread);
    if (thread.usable) {
      return thread;
    }
    this.threads.delete(thread);
    return this.idleThread();
  }

  private newThread(): Thread | undefined {
    if (this.threads.size >= this.max) {
      return undefined;
    }
    const thread = new Thread();
    this.threads.add(thread);
    return thread;
  }

  private free(thread: Thread): void {
    if (!thread.usable) {
      this.threads.delete(thread);
    }
    const next = this.waiting.values().next().value;
    if (next !== undefined) {
      const replacement = thread.usable ? thread : this.newThread();
      if (replacement !== undefined) {
        this.waiting.delete(next);
        next.resolve(replacement);
      }
    } else if (thread.usable && !this.closed) {
      this.rest(thread);
    }
  }

  private rest(thread: Thread): void {
    const timer = setTimeout(() => {
      this.idle.delete(thread);
      this.threads.delete(thread);
      void thread.stop();
    }, this.settings.idleTimeout);
    timer.unref();
    this.idle.set(thread, timer);
  }
}

dependsOn(Threads, ThreadsConfig);

function signalOf({
  signal: own,
  timeout,
}: ThreadOptions): AbortSignal | undefined {
  const signal = currentSignal(own);
  if (timeout === undefined) {
    return signal;
  }
  const limit = AbortSignal.timeout(
    toMilliseconds(timeout, 'Threads.run() timeout'),
  );
  return signal === undefined ? limit : AbortSignal.any([signal, limit]);
}

/**
 * Defines a task from the function called `name` that a module exports. The
 * function takes one argument and starts without the application: it can
 * import what it needs, but not `inject()`. Import its type only, so that this
 * thread doesn't load the module.
 *
 * ```ts
 * import type { resize } from './images.task.js';
 *
 * export const resizeImage = defineThreadTask<typeof resize>(
 *   'resize',
 *   new URL('./images.task.js', import.meta.url),
 * );
 * ```
 */
export function defineThreadTask<Run extends TaskFunction>(
  name: string,
  url: URL,
): ThreadTask<Parameters<Run>[0], ReturnType<Run>> {
  return new ThreadTask(name, sourceOf(url));
}

function sourceOf(url: URL): URL {
  if (url.protocol !== 'file:' || !url.pathname.endsWith('.js')) {
    return url;
  }
  const source = new URL(url.href.replace(/\.js$/, '.ts'));
  return !existsSync(fileURLToPath(url)) && existsSync(fileURLToPath(source))
    ? source
    : url;
}

/** Lets the application inject `Threads`, configured by the `threads` section. */
export function provideThreads(
  values?: ConfigValues<typeof ThreadsConfig>,
): Provider[] {
  return provideConfig(ThreadsConfig, values);
}
