import { once } from 'node:events';
import { Worker } from 'node:worker_threads';

const RUN_TASKS = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', async ({ url, name, input }) => {
  try {
    const run = (await import(url))[name];
    if (typeof run !== 'function') {
      throw new TypeError(url + ' does not export a function "' + name + '".');
    }
    parentPort.postMessage({ ok: true, value: await run(input) });
  } catch (error) {
    try {
      parentPort.postMessage({ ok: false, error });
    } catch {
      parentPort.postMessage({ ok: false, error: new Error(String(error)) });
    }
  }
});
`;

type Reply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: unknown };

export interface ThreadWork {
  readonly url: string;
  readonly name: string;
  readonly input: unknown;
  readonly transfer: readonly ArrayBuffer[];
  readonly signal: AbortSignal | undefined;
}

export class Thread {
  private readonly worker = new Worker(RUN_TASKS, { eval: true });
  private readonly exited = once(this.worker, 'exit');
  private died = false;

  constructor() {
    this.worker.unref();
    this.worker.on('error', ignore);
    this.worker.once('exit', () => {
      this.died = true;
    });
  }

  get usable(): boolean {
    return !this.died;
  }

  async run(work: ThreadWork): Promise<unknown> {
    const { url, name, input, transfer, signal } = work;
    const { worker } = this;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const reply = (message: Reply): void => {
      if (message.ok) {
        resolve(message.value);
      } else {
        reject(message.error);
      }
    };
    const exit = (): void => {
      reject(new Error('The thread ended before its task did.'));
    };
    const abort = (): void => {
      reject(signal?.reason);
      void this.stop();
    };
    worker.on('message', reply).on('error', reject).on('exit', exit);
    signal?.addEventListener('abort', abort, { once: true });
    worker.ref();
    try {
      worker.postMessage({ url, name, input }, [...transfer]);
      return await promise;
    } finally {
      worker.unref();
      signal?.removeEventListener('abort', abort);
      worker.off('message', reply).off('error', reject).off('exit', exit);
    }
  }

  async stop(): Promise<void> {
    this.died = true;
    await this.worker.terminate();
    await this.exited;
  }
}

function ignore(): void {
  return undefined;
}
