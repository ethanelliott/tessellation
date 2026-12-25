import { createTestApplication } from '@tessellation/core/testing';
import { provideHttp, provideRoutes } from '@tessellation/http';
import { testClient } from '@tessellation/http/testing';
import { Database, provideDatabase, sql } from '@tessellation/sqlite';
import { expect, it } from 'vitest';

import { noteRoutes, notes } from './notes.ts';

it('adds a note and lists it', async () => {
  await using app = await createTestApplication({
    providers: [
      provideDatabase({ tables: [notes] }),
      provideRoutes(noteRoutes),
      provideHttp(),
    ],
    config: { sqlite: { path: ':memory:' } },
  });
  await app.get(Database).query(sql`
    create table notes (id integer primary key, text text, pinned integer default 0)
  `);
  const client = testClient(app);

  await client.post('/notes', { text: 'Buy milk' });

  const response = await client.get('/notes');
  expect(await response.json()).toEqual([
    { id: 1, text: 'Buy milk', pinned: false },
  ]);
});
