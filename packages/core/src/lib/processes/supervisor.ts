import type { HealthServerResponse } from '../health/health-server.js';
import type { Logger } from '../logging/logger.js';
import { timerDelay } from '../util/timeout.js';
import {
  type FromProcess,
  fromProcess,
  type ToProcess,
  wrap,
} from './messages.js';

const FIRST_DELAY = 100;
const LONGEST_DELAY = 30_000;
const STABLE_AFTER = 60_000;
const ANSWER_TIMEOUT = 5000;

export interface Child {
  readonly pid: number | undefined;
  send: (message: object) => void;
  kill: () => void;
  onMessage: (receive: (message: unknown) => void) => void;
  onExit: (
    exited: (code: number | null, signal: string | null) => void,
  ) => void;
}

export interface SupervisorOptions {
  readonly count: number;
  readonly fork: (number: number) => Child;
  readonly log: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly stopTimeout: number;
}

interface Slot {
  readonly number: number;
  child: Child | undefined;
  state: 'starting' | 'running' | 'gone';
  startedAt: number;
  failures: number;
  restart: NodeJS.Timeout | undefined;
}

export interface Answered {
  readonly number: number;
  readonly response: HealthServerResponse | undefined;
}

export class Supervisor {
  stopping = false;
  private readonly slots: Slot[];
  private readonly finished: PromiseWithResolvers<void> =
    Promise.withResolvers();
  private readonly asked = new Map<
    number,
    (response: HealthServerResponse | undefined) => void
  >();
  private questions = 0;
  private everStarted = false;
  private failed = false;
  private killing: NodeJS.Timeout | undefined;

  constructor(private readonly options: SupervisorOptions) {
    this.slots = Array.from({ length: options.count }, (_, index) => ({
      number: index + 1,
      child: undefined,
      state: 'gone',
      startedAt: 0,
      failures: 0,
      restart: undefined,
    }));
  }

  async run(): Promise<number> {
    this.spawn(this.slots[0]);
    await this.finished.promise;
    clearTimeout(this.killing);
    return this.failed ? 1 : 0;
  }

  stop(): void {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    for (const slot of this.slots) {
      clearTimeout(slot.restart);
      this.tell(slot, { kind: 'stop' });
    }
    if (Number.isFinite(this.options.stopTimeout)) {
      this.killing = setTimeout(
        () => this.kill(),
        timerDelay(this.options.stopTimeout),
      );
    }
    this.finishIfGone();
  }

  kill(): void {
    for (const { child, number } of this.slots) {
      if (child !== undefined) {
        this.options.log.error('Process did not stop in time; killing it', {
          process: number,
        });
        child.kill();
      }
    }
  }

  ask(path: string): Promise<Answered[]> {
    return Promise.all(
      this.slots
        .filter((slot) => slot.state === 'running')
        .map(async (slot) => ({
          number: slot.number,
          response: await this.askOne(slot, path),
        })),
    );
  }

  private askOne(
    slot: Slot,
    path: string,
  ): Promise<HealthServerResponse | undefined> {
    this.questions += 1;
    const id = this.questions;
    return new Promise((resolve) => {
      const answered = (response: HealthServerResponse | undefined): void => {
        clearTimeout(timer);
        this.asked.delete(id);
        resolve(response);
      };
      const timer = setTimeout(() => {
        answered({
          status: 503,
          contentType: 'text/plain; charset=utf-8',
          body: `Process ${slot.number} did not answer.`,
        });
      }, ANSWER_TIMEOUT);
      this.asked.set(id, answered);
      this.tell(slot, { kind: 'ask', id, path });
    });
  }

  private spawn(slot: Slot): void {
    const child = this.options.fork(slot.number);
    slot.child = child;
    slot.state = 'starting';
    slot.startedAt = performance.now();
    child.onMessage((received) => {
      const message = fromProcess(received);
      if (message !== undefined) {
        this.receive(slot, message);
      }
    });
    child.onExit((code, signal) => {
      this.exited(slot, code, signal);
    });
  }

  private receive(slot: Slot, message: FromProcess): void {
    switch (message.kind) {
      case 'started':
        this.started(slot);
        break;
      case 'publish':
        for (const other of this.slots) {
          if (other !== slot) {
            this.tell(other, message);
          }
        }
        break;
      case 'answer':
        this.asked.get(message.id)?.(message.response);
        break;
    }
  }

  private started(slot: Slot): void {
    slot.state = 'running';
    this.options.log.info('Process started', {
      process: slot.number,
      processPid: slot.child?.pid,
    });
    if (this.stopping) {
      this.tell(slot, { kind: 'stop' });
      return;
    }
    if (!this.everStarted) {
      this.everStarted = true;
      for (const other of this.slots.slice(1)) {
        this.spawn(other);
      }
    }
  }

  private exited(slot: Slot, code: number | null, signal: string | null): void {
    slot.child = undefined;
    slot.state = 'gone';
    const fields = { process: slot.number, exitCode: code, signal };
    if (this.stopping) {
      this.failed ||= code !== 0;
      this.finishIfGone();
      return;
    }
    if (!this.everStarted) {
      this.options.log.error('The first process did not start', fields);
      this.failed = true;
      this.stop();
      return;
    }
    if (performance.now() - slot.startedAt > STABLE_AFTER) {
      slot.failures = 0;
    }
    const delay = Math.min(FIRST_DELAY * 2 ** slot.failures, LONGEST_DELAY);
    slot.failures += 1;
    this.options.log.error('Process exited; starting another', {
      ...fields,
      delayMs: delay,
    });
    slot.restart = setTimeout(() => this.spawn(slot), delay);
  }

  private tell(slot: Slot, message: ToProcess): void {
    slot.child?.send(wrap(message));
  }

  private finishIfGone(): void {
    if (this.slots.every(({ child }) => child === undefined)) {
      this.finished.resolve();
    }
  }
}
