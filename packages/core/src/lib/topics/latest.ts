interface Waiting<T> {
  readonly timer: NodeJS.Timeout;
  next?: { readonly value: T };
}

export class Latest<K, T> {
  private readonly waiting = new Map<K, Waiting<T>>();

  constructor(
    private readonly every: number,
    private readonly send: (value: T, key: K) => void,
  ) {}

  offer(key: K, value: T): void {
    const waiting = this.waiting.get(key);
    if (waiting === undefined) {
      this.sendNow(key, value);
    } else {
      waiting.next = { value };
    }
  }

  clear(): void {
    for (const { timer } of this.waiting.values()) {
      clearTimeout(timer);
    }
    this.waiting.clear();
  }

  private sendNow(key: K, value: T): void {
    const timer = setTimeout(() => {
      const next = this.waiting.get(key)?.next;
      this.waiting.delete(key);
      if (next !== undefined) {
        this.sendNow(key, next.value);
      }
    }, this.every).unref();
    this.waiting.set(key, { timer });
    this.send(value, key);
  }
}
