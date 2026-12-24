/** How a live connection waits before it connects again. */
export interface ReconnectOptions {
  /** Milliseconds before the first attempt, doubled for each one after it. Defaults to 1000. */
  delay?: number;
  /** The most milliseconds between attempts. Defaults to 30,000. */
  maxDelay?: number;
}

const DELAY = 1000;
const MAX_DELAY = 30_000;
const STABLE = 5000;

export class Backoff {
  private attempts = 0;
  private connectedAt: number | undefined;
  private delay: number;
  private readonly maxDelay: number;

  constructor({ delay = DELAY, maxDelay = MAX_DELAY }: ReconnectOptions) {
    this.delay = delay;
    this.maxDelay = maxDelay;
  }

  startFrom(delay: number): void {
    this.delay = delay;
  }

  connected(): void {
    this.connectedAt = Date.now();
  }

  received(): void {
    this.attempts = 0;
  }

  next(): number {
    if (
      this.connectedAt !== undefined &&
      Date.now() - this.connectedAt >= STABLE
    ) {
      this.attempts = 0;
    }
    this.connectedAt = undefined;
    const longest = Math.min(
      this.delay * 2 ** this.attempts,
      Math.max(this.delay, this.maxDelay),
    );
    this.attempts += 1;
    return longest * (0.5 + Math.random() / 2);
  }
}
