export class SharedLookups<T> {
  private readonly running = new Map<string, Promise<T>>();

  constructor(private readonly look: (key: string) => Promise<T>) {}

  get(key: string): Promise<T> {
    let result = this.running.get(key);
    if (result === undefined) {
      result = this.look(key).finally(() => this.running.delete(key));
      this.running.set(key, result);
    }
    return result;
  }
}
