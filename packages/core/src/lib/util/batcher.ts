import { uninterruptible } from '../async/interruptible.js';

const LARGEST = 1000;

interface Waiting<T> {
  readonly item: T;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Collects items while `flush` is at work on earlier ones, and then hands
 * them to it together, up to 1000 at a time.
 */
export class Batcher<T> {
  private readonly waiting: Waiting<T>[] = [];
  private flushing: Promise<void> | undefined;

  constructor(private readonly flush: (items: T[]) => Promise<unknown>) {}

  /** Resolves once a flush with the item did. */
  add(item: T): Promise<void> {
    const added = new Promise<void>((resolve, reject) => {
      this.waiting.push({ item, resolve, reject });
    });
    this.flushing ??= uninterruptible(() => this.flushAll()).finally(() => {
      this.flushing = undefined;
    });
    return added;
  }

  /** Resolves once nothing is left to flush. */
  async settled(): Promise<void> {
    await this.flushing;
  }

  private async flushAll(): Promise<void> {
    await Promise.resolve();
    while (this.waiting.length > 0) {
      const batch = this.waiting.splice(0, LARGEST);
      try {
        await this.flush(batch.map(({ item }) => item));
        batch.forEach(({ resolve }) => {
          resolve();
        });
      } catch (error) {
        batch.forEach(({ reject }) => {
          reject(error);
        });
      }
    }
  }
}
