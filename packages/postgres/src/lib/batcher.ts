const LARGEST = 1000;

interface Waiting<T> {
  readonly item: T;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

export class Batcher<T> {
  private readonly waiting: Waiting<T>[] = [];
  private flushing: Promise<void> | undefined;

  constructor(private readonly flush: (items: T[]) => Promise<unknown>) {}

  add(item: T): Promise<void> {
    const added = new Promise<void>((resolve, reject) => {
      this.waiting.push({ item, resolve, reject });
    });
    this.flushing ??= this.flushAll().finally(() => {
      this.flushing = undefined;
    });
    return added;
  }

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
