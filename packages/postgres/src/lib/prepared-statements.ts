const SEEN_PER_STATEMENT = 10;

export class PreparedStatements {
  private readonly names = new Map<string, string>();
  private readonly seen = new Set<string>();
  private made = 0;

  constructor(private readonly limit: number) {}

  nameOf(text: string, values: readonly unknown[]): string | undefined {
    if (this.limit === 0 || values.length === 0) {
      return undefined;
    }
    const name = this.names.get(text);
    if (name !== undefined || this.names.size >= this.limit) {
      return name;
    }
    if (this.seen.delete(text)) {
      return this.prepare(text);
    }
    if (this.seen.size >= this.limit * SEEN_PER_STATEMENT) {
      this.seen.clear();
    }
    this.seen.add(text);
    return undefined;
  }

  renew(text: string): void {
    if (this.names.has(text)) {
      this.prepare(text);
    }
  }

  private prepare(text: string): string {
    this.made += 1;
    const name = `tessellation_${this.made}`;
    this.names.set(text, name);
    return name;
  }
}

export function isStalePlan(error: unknown): boolean {
  return (
    error instanceof Error &&
    'routine' in error &&
    error.routine === 'RevalidateCachedQuery'
  );
}
