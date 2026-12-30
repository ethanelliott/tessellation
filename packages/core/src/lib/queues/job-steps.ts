import { uninterruptible } from '../async/interruptible.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { withLogFields } from '../logging/log-context.js';
import { Tracer } from '../tracing/tracing.js';
import type { Json } from '../util/json-type.js';
import type { JobEvent } from './job-event.js';
import type {
  ClaimedJob,
  QueueBackend,
  SavedStep,
  StepKey,
  StepKind,
} from './queue-backend.js';

const FOREVER = 100 * 365 * 86_400_000;

export const LOST =
  'This worker lost the job: it was cancelled, or another worker took it over.';

export class LostError extends Error {
  override readonly name = 'LostError';
}

export class Suspension {
  constructor(
    readonly wait: number,
    readonly eventsSeen: number,
  ) {}
}

export class ProgressError extends Error {
  override readonly name = 'ProgressError';
}

export interface StepOptions {
  /** Run the step in a transaction that also records it, so that what it writes to the queue's database happens exactly once. */
  readonly transaction?: boolean;
}

/** What lets a job take days: it goes on where it was after each of these. */
export interface DurableSteps {
  /**
   * Runs `run` once for this job, however often the job starts again, and
   * returns its result as JSON keeps it. Give each step of a job a name of its
   * own.
   *
   * ```ts
   * const charge = await step('charge', () => payments.charge(order));
   * ```
   */
  readonly step: <R>(
    name: string,
    run: () => R | Promise<R>,
    options?: StepOptions,
  ) => Promise<Json<R>>;
  /** Lets go of the worker, and continues the job after a duration or at a time. */
  readonly sleep: (name: string, until: Duration | Date) => Promise<void>;
  /** Lets go of the worker until `emit()` sends the event, now or earlier. Resolves with its value, or with undefined after `timeout`. */
  readonly waitFor: WaitFor;
}

export interface WaitFor {
  <T>(event: JobEvent<T>): Promise<Json<T>>;
  <T>(
    event: JobEvent<T>,
    options: { readonly timeout: Duration },
  ): Promise<Json<T> | undefined>;
}

interface StepsOptions {
  readonly backend: QueueBackend;
  readonly signal: AbortSignal;
  readonly inTransaction: boolean;
}

interface Deadline {
  readonly until: number | null;
  readonly timedOut?: true;
}

type Outcome = { readonly value: unknown } | 'paused';

type Saved = ReadonlyMap<string, SavedStep>;

export class JobSteps {
  private readonly tracer = inject(Tracer);
  private readonly calls = new Map<string, number>();
  private readonly taken = new Map<string, number>();
  private readonly running = new Set<Promise<unknown>>();
  private readonly pauses: number[] = [];
  private readonly suspension = Promise.withResolvers<Suspension>();
  private saved: Promise<Saved> | undefined;
  private eventsSeen = 0;
  private progressed = false;

  constructor(
    private readonly job: Pick<ClaimedJob, 'id' | 'attempt'>,
    private readonly options: StepsOptions,
  ) {}

  async run<R>(
    work: (steps: DurableSteps) => R | Promise<R>,
  ): Promise<R | Suspension> {
    try {
      return await Promise.race([
        work({
          step: (name, run, options) => this.step(name, run, options),
          sleep: (name, until) => this.sleep(name, until),
          waitFor: this.waitFor,
        }),
        this.suspension.promise,
      ]);
    } catch (error) {
      await Promise.allSettled(this.running);
      throw this.progressed
        ? new ProgressError('A step after a finished one failed.', {
            cause: error,
          })
        : error;
    } finally {
      await Promise.allSettled(this.running);
    }
  }

  private step<R>(
    name: string,
    run: () => R | Promise<R>,
    { transaction = false }: StepOptions = {},
  ): Promise<Json<R>> {
    const key = this.next('step', name);
    return this.track(async () => {
      const step = (await this.load()).get(idOf(key));
      const value =
        step === undefined
          ? await this.take(key, run, transaction)
          : (step.value ?? undefined);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- it is the JSON of what this step returned.
      return parsed(value) as Json<R>;
    });
  }

  private take(
    key: StepKey,
    run: () => unknown,
    transaction: boolean,
  ): Promise<string | undefined> {
    this.options.signal.throwIfAborted();
    const running = async (): Promise<string | undefined> => {
      const value = JSON.stringify(await run()) as string | undefined;
      await this.save(key, value);
      return value;
    };
    return withLogFields({ step: key.name }, () =>
      this.tracer.span(`step ${key.name}`, async () => {
        const value = transaction
          ? await this.options.backend.transaction(running)
          : await running();
        this.progressed = true;
        return value;
      }),
    );
  }

  private sleep(name: string, time: Duration | Date): Promise<void> {
    const key = this.next('sleep', name);
    return this.track(async () => {
      const { until } = await this.deadline(key, () =>
        time instanceof Date ? time.getTime() : Date.now() + finite(time, name),
      );
      return until === null || Date.now() >= until
        ? { value: undefined }
        : this.pause(until);
    }).then(valueOf<undefined>);
  }

  private readonly waitFor = <T>(
    { name }: JobEvent<T>,
    { timeout }: { readonly timeout?: Duration } = {},
  ): Promise<T> => {
    const key = this.next('wait', name);
    return this.track(async () => {
      const { until, timedOut } = await this.deadline(key, () =>
        timeout === undefined ? null : Date.now() + finite(timeout, name),
      );
      if (timedOut === true) {
        return { value: undefined };
      }
      const event = await this.nextEvent(name);
      if (event !== undefined) {
        return { value: parsed(event.value ?? undefined) };
      }
      if (until !== null && Date.now() >= until) {
        await this.save(key, JSON.stringify({ until, timedOut: true }));
        return { value: undefined };
      }
      return this.pause(until ?? Number.POSITIVE_INFINITY);
    }).then(valueOf<T>);
  };

  private async nextEvent(name: string): Promise<SavedStep | undefined> {
    const position = (this.taken.get(name) ?? 0) + 1;
    const event = (await this.load()).get(
      idOf({ kind: 'event', name, position }),
    );
    if (event !== undefined) {
      this.taken.set(name, position);
    }
    return event;
  }

  private async deadline(
    key: StepKey,
    until: () => number | null,
  ): Promise<Deadline> {
    const step = (await this.load()).get(idOf(key));
    if (step !== undefined) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- sleep() and waitFor() save nothing else.
      return parsed(step.value ?? undefined) as Deadline;
    }
    const deadline = { until: until() };
    await this.save(key, JSON.stringify(deadline));
    return deadline;
  }

  private pause(until: number): 'paused' {
    this.pauses.push(until);
    return 'paused';
  }

  private track<R>(work: () => Promise<R>): Promise<R> {
    const running = work().finally(() => {
      this.running.delete(running);
      this.suspendSoon();
    });
    this.running.add(running);
    return running;
  }

  private suspendSoon(): void {
    setImmediate(() => {
      if (this.running.size === 0 && this.pauses.length > 0) {
        const wait = Math.max(Math.min(...this.pauses) - Date.now(), 0);
        this.suspension.resolve(
          new Suspension(Math.min(wait, FOREVER), this.eventsSeen),
        );
      }
    });
  }

  private next(kind: StepKind, name: string): StepKey {
    const id = idOf({ kind, name, position: 0 });
    const position = (this.calls.get(id) ?? 0) + 1;
    this.calls.set(id, position);
    return { kind, name, position };
  }

  private load(): Promise<Saved> {
    this.saved ??= this.read();
    return this.saved;
  }

  private async read(): Promise<Saved> {
    if (this.options.inTransaction) {
      throw new TypeError(
        'A worker with transaction: true cannot take steps, sleep or wait. Give the step that needs it transaction: true instead.',
      );
    }
    const steps = await uninterruptible(() =>
      this.options.backend.steps.list(this.job.id),
    );
    this.eventsSeen = steps.filter(({ kind }) => kind === 'event').length;
    return new Map(steps.map((step) => [idOf(step), step]));
  }

  private async save(key: StepKey, value: string | undefined): Promise<void> {
    const saved = await uninterruptible(() =>
      this.options.backend.steps.save(this.job, key, value),
    );
    if (!saved) {
      throw new LostError(LOST);
    }
  }
}

async function valueOf<T>(outcome: Outcome): Promise<T> {
  if (outcome === 'paused') {
    return new Promise<never>(() => undefined);
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- emit() took the value as T; without a timeout it is never missing.
  return outcome.value as T;
}

function idOf({ kind, name, position }: StepKey): string {
  return `${kind} ${position} ${name}`;
}

function finite(time: Duration, name: string): number {
  return Math.min(toMilliseconds(time, `duration of "${name}"`), FOREVER);
}

function parsed(json: string | undefined): unknown {
  return json === undefined ? undefined : JSON.parse(json);
}
