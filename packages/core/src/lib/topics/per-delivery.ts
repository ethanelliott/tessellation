let current: object | undefined;

export function duringDelivery(deliver: () => void): void {
  const outer = current;
  current = {};
  try {
    deliver();
  } finally {
    current = outer;
  }
}

export class PerDelivery<K, R> {
  private readonly results = new WeakMap<object, Map<K, { result: R }>>();

  get(key: K, make: () => R): R {
    if (current === undefined) {
      return make();
    }
    let results = this.results.get(current);
    if (results === undefined) {
      results = new Map();
      this.results.set(current, results);
    }
    let found = results.get(key);
    if (found === undefined) {
      found = { result: make() };
      results.set(key, found);
    }
    return found.result;
  }
}
