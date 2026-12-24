export class InFlight {
  count = 0;
  private idle: PromiseWithResolvers<void> | undefined;

  add(): void {
    this.count += 1;
  }

  readonly remove = (): void => {
    this.count -= 1;
    if (this.count === 0) {
      this.idle?.resolve();
      this.idle = undefined;
    }
  };

  drain(): Promise<void> {
    if (this.count === 0) {
      return Promise.resolve();
    }
    this.idle ??= Promise.withResolvers();
    return this.idle.promise;
  }
}
