export const INTERRUPTED = Symbol('interrupted');

export class Interruptible {
  private wake: (() => void) | undefined;
  private readonly onAbort = (): void => {
    this.wake?.();
  };

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener('abort', this.onAbort, { once: true });
  }

  wait<T>(work: T | PromiseLike<T>): Promise<T | typeof INTERRUPTED> {
    return new Promise((resolve, reject) => {
      this.wake = () => resolve(INTERRUPTED);
      Promise.resolve(work).then(resolve, reject);
      if (this.signal.aborted) {
        resolve(INTERRUPTED);
      }
    });
  }

  release(): void {
    this.wake = undefined;
    this.signal.removeEventListener('abort', this.onAbort);
  }
}
