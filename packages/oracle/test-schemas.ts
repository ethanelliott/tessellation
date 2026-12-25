import { randomBytes } from 'node:crypto';

import oracledb from 'oracledb';
import { inject } from 'vitest';

import { loginOf } from './src/lib/config.js';

const PASSWORD = 'tessellation1';

export class TestSchemas {
  private readonly users: string[] = [];
  private connection: oracledb.Connection | undefined;

  async create(): Promise<string> {
    const user = `test_${randomBytes(6).toString('hex')}`;
    const connection = await this.connected();
    await connection.execute(
      `create user ${user} identified by "${PASSWORD}" quota unlimited on users`,
    );
    await connection.execute(
      `grant create session, create table, create view, create materialized view, create sequence, create procedure, create trigger to ${user}`,
    );
    this.users.push(user);
    const url = new URL(inject('oracleUrl'));
    url.username = user;
    url.password = PASSWORD;
    return url.href;
  }

  async drop(): Promise<void> {
    const connection = await this.connected();
    for (const user of this.users.splice(0)) {
      await connection.execute(`drop user ${user} cascade`);
    }
    await connection.close();
    this.connection = undefined;
  }

  private async connected(): Promise<oracledb.Connection> {
    this.connection ??= await oracledb.getConnection(
      loginOf(inject('oracleUrl')),
    );
    return this.connection;
  }
}
