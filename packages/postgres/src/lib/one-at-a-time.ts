import pg from 'pg';

export class OneAtATime {
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: pg.Client) {}

  query(text: string, values?: unknown[]): Promise<unknown> {
    const result = this.last.then(() => this.client.query(text, values));
    this.last = result.catch((error: unknown) => {
      this.endIfUnusable(error);
    });
    return result;
  }

  private endIfUnusable(error: unknown): void {
    if (!(error instanceof pg.DatabaseError)) {
      void this.client.end();
    }
  }
}
