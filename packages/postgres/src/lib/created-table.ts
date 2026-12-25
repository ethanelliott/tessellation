import type pg from 'pg';

export class CreatedTable {
  private creating: Promise<void> | undefined;

  constructor(
    private readonly pool: pg.Pool,
    readonly name: string,
    private readonly columns: string,
  ) {}

  async ready(): Promise<void> {
    this.creating ??= this.create();
    try {
      await this.creating;
    } catch (error) {
      this.creating = undefined;
      throw error;
    }
  }

  private async create(): Promise<void> {
    const { rows } = await this.pool.query<{ found: boolean }>({
      text: `select to_regclass($1) is not null as found`,
      values: [this.name],
    });
    if (rows[0]?.found) {
      return;
    }
    await this.pool.query(
      `select pg_advisory_xact_lock(hashtext('${this.name}'));
       create table if not exists ${this.name} (${this.columns})`,
    );
  }
}
