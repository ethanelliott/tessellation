import type { StatementSync } from 'node:sqlite';

export class StatementCache {
  private readonly statements = new Map<string, StatementSync>();

  constructor(private readonly limit: number) {}

  get(text: string, prepare: () => StatementSync): StatementSync {
    const cached = this.statements.get(text);
    if (cached !== undefined) {
      this.statements.delete(text);
      this.statements.set(text, cached);
      return cached;
    }
    const statement = prepare();
    if (this.limit > 0) {
      this.statements.set(text, statement);
      if (this.statements.size > this.limit) {
        const [oldest] = this.statements.keys();
        this.statements.delete(oldest);
      }
    }
    return statement;
  }

  clear(): void {
    this.statements.clear();
  }
}
