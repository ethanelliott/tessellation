const LONGEST_TIMER = 2 ** 31 - 1;

interface Deadline {
  readonly at: number;
  readonly expire: () => void;
}

export class RequestDeadlines {
  private readonly pending = new Set<Deadline>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly timeout: number) {}

  add(expire: () => void): () => void {
    const deadline = { at: performance.now() + this.timeout, expire };
    this.pending.add(deadline);
    if (this.timer === undefined) {
      this.wakeIn(this.timeout);
    }
    return () => {
      this.pending.delete(deadline);
    };
  }

  private wakeIn(delay: number): void {
    this.timer = setTimeout(this.expireDue, Math.min(delay, LONGEST_TIMER));
    this.timer.unref();
  }

  private readonly expireDue = (): void => {
    this.timer = undefined;
    const now = performance.now();
    for (const deadline of this.pending) {
      if (deadline.at > now) {
        this.wakeIn(Math.ceil(deadline.at - now));
        return;
      }
      this.pending.delete(deadline);
      deadline.expire();
    }
  };
}
