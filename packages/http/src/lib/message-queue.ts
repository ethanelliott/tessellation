type Message = string | Uint8Array;

interface MessageQueueOptions {
  readonly limit: number;
  readonly handle: (message: Message) => Promise<void> | undefined;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly overflow: () => void;
}

const MAX_WAITING = 4 * 1024 * 1024;
const ENTRY_SIZE = 64;

export class MessageQueue {
  private running = 0;
  private waiting: Message[] = [];
  private next = 0;
  private waitingSize = 0;
  private overflowed = false;
  private readonly emptied: (() => void)[] = [];

  constructor(private readonly options: MessageQueueOptions) {}

  add(message: Message): void {
    if (this.overflowed) {
      return;
    }
    if (this.isEmpty && this.running < this.options.limit) {
      this.start(message);
      return;
    }
    if (this.waitingSize > MAX_WAITING) {
      this.overflowed = true;
      this.clear();
      this.options.overflow();
      return;
    }
    if (this.isEmpty) {
      this.options.pause();
    }
    this.waiting.push(message);
    this.waitingSize += message.length + ENTRY_SIZE;
  }

  whenEmpty(then: () => void): void {
    if (this.isEmpty) {
      then();
    } else {
      this.emptied.push(then);
    }
  }

  private get isEmpty(): boolean {
    return this.waiting.length === 0;
  }

  private start(message: Message): void {
    const work = this.options.handle(message);
    if (work !== undefined) {
      this.running += 1;
      void work.finally(() => {
        this.running -= 1;
        this.startWaiting();
      });
    }
  }

  private startWaiting(): void {
    if (this.isEmpty) {
      return;
    }
    while (
      this.next < this.waiting.length &&
      this.running < this.options.limit
    ) {
      const message = this.waiting[this.next];
      this.next += 1;
      this.waitingSize -= message.length + ENTRY_SIZE;
      this.start(message);
    }
    if (this.next === this.waiting.length) {
      this.clear();
      this.options.resume();
    }
  }

  private clear(): void {
    this.waiting = [];
    this.next = 0;
    this.waitingSize = 0;
    for (const then of this.emptied.splice(0)) {
      then();
    }
  }
}
