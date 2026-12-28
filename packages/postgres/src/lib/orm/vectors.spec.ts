import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { vector as pgvector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  anyOf,
  deletedAt,
  eq,
  id,
  integer,
  relations,
  table,
  text,
  vector,
} from '@tessellation/orm';
import { generateMigration, schemaChanges } from '@tessellation/orm/dialect';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { Database, provideDatabase, sql } from '../../index.js';
import { postgresSchema } from './schema-dialect.js';
import { migratedSchema, migratedSchemaAt } from './scratch.js';

const authors = table('authors', { id: id(), name: text() });

const noteTable = table('notes', {
  id: id(),
  title: text(),
  authorId: integer().default(1),
  embedding: vector(3).nullable().index(),
  color: vector(2, { distance: 'euclidean' }).defaultFn(() => [0, 0]),
  taste: vector(2, { distance: 'dot' }).defaultFn(() => [1, 1]),
  deletedAt: deletedAt(),
});

const { notes } = relations(
  { notes: noteTable, authors },
  {
    notes: (r) => ({
      author: r.one('authors', 'authorId'),
    }),
  },
);

const tables = [authors, notes];

const apps: Application[] = [];
const directories: string[] = [];
let pglite: PGlite;
let server: PGLiteSocketServer;
let url: string;

beforeAll(async () => {
  pglite = await PGlite.create({ extensions: { vector: pgvector } });
  server = new PGLiteSocketServer({
    db: pglite,
    port: 0,
    host: '127.0.0.1',
    maxConnections: 4,
  });
  await server.start();
  url = `postgres://postgres@127.0.0.1:${server.getServerConn().split(':').at(-1) ?? ''}/postgres`;
});

afterAll(async () => {
  await server.stop();
  await pglite.close();
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  await pglite.exec('drop schema public cascade; create schema public;');
});

async function start(): Promise<Database> {
  const directory = mkdtempSync(join(tmpdir(), 'orm-vectors-'));
  directories.push(directory);
  await generateMigration({
    tables,
    current: await migratedSchemaAt(url, directory),
    dialect: postgresSchema,
    directory,
    name: 'create notes',
  });
  const app = createApplication({
    providers: [
      provideConfigValues({
        logging: { level: 'silent' },
        postgres: { url, max: 1, migrations: directory, checkSchema: 'fail' },
      }),
      provideDatabase({ tables }),
    ],
  });
  apps.push(app);
  await app.start();
  return app.injector.get(Database);
}

async function seeded(): Promise<Database> {
  const db = await start();
  await db.from(authors).insertMany([{ name: 'Ada' }, { name: 'Bob' }]);
  await db
    .from(notes)
    .insertMany([
      { title: 'far', embedding: [-1, 0, 0], color: [3, 4], taste: [1, 2] },
      { title: 'near', embedding: [2, 0, 0], color: [0, 1], taste: [5, 5] },
      { title: 'middle', embedding: [0, 3, 0], authorId: 2 },
      { title: 'none' },
    ]);
  return db;
}

describe('nearest()', () => {
  it('finds the nearest rows first, with their distance', async () => {
    const db = await seeded();
    const found = await db
      .from(notes)
      .nearest('embedding', [1, 0, 0], { limit: 10 });
    expect(found.map(({ row, distance }) => [row.title, distance])).toEqual([
      ['near', 0],
      ['middle', 1],
      ['far', 2],
    ]);
    expect(found[0]?.row.embedding).toEqual([2, 0, 0]);
    expect(
      await db.from(notes).nearest('embedding', [1, 0, 0], { limit: 1 }),
    ).toHaveLength(1);
  });

  it('measures as the column says', async () => {
    const db = await seeded();
    const by = async (
      column: 'color' | 'taste',
      to: number[],
    ): Promise<unknown[]> =>
      (
        await db.from(notes).nearest(column, to, {
          select: ['title'],
          where: { title: anyOf(['far', 'near']) },
          limit: 2,
        })
      ).map(({ row, distance }) => [row, distance]);
    expect(await by('color', [0, 0])).toEqual([
      [{ title: 'near' }, 1],
      [{ title: 'far' }, 5],
    ]);
    expect(await by('taste', [2, 3])).toEqual([
      [{ title: 'near' }, -25],
      [{ title: 'far' }, -8],
    ]);
  });

  it('takes conditions, columns, relations, a range and pages', async () => {
    const db = await seeded();
    const repository = db.from(notes);
    expect(
      await repository.nearest('embedding', [1, 0, 0], {
        select: ['title'],
        with: { author: { select: ['name'] } },
        where: { authorId: 2 },
        limit: 5,
      }),
    ).toEqual([
      { row: { title: 'middle', author: { name: 'Bob' } }, distance: 1 },
    ]);
    const near = await repository.nearest('embedding', [1, 0, 0], {
      within: 1,
      limit: 5,
      offset: 1,
    });
    expect(near.map(({ row }) => row.title)).toEqual(['middle']);
    await repository.delete({ title: 'near' });
    const left = await repository.nearest('embedding', [1, 0, 0], { limit: 1 });
    expect(left[0]?.row.title).toBe('middle');
  });

  it('stores vectors in single precision and compares them whole', async () => {
    const db = await seeded();
    const repository = db.from(notes);
    const embedding = [0.1, -1e-7, 12_345.678];
    const stored = await repository.insert({ title: 'fine', embedding });
    for (const [index, value] of (stored.embedding ?? []).entries()) {
      expect(Math.fround(value)).toBe(Math.fround(embedding[index]));
    }
    expect(await repository.count({ embedding: eq(embedding) })).toBe(1);
    const [updated] = await repository.update(
      { title: 'fine' },
      { embedding: null },
    );
    expect(updated.embedding).toBeNull();
  });

  it('has no direction to compare for a vector of zeros', async () => {
    const db = await seeded();
    const found = await db
      .from(notes)
      .nearest('embedding', [0, 0, 0], { limit: 5 });
    expect(found.map(({ distance }) => distance)).toEqual([
      Number.NaN,
      Number.NaN,
      Number.NaN,
    ]);
  });

  it('refuses vectors that do not fit', async () => {
    const db = await seeded();
    const repository = db.from(notes);
    await expect(
      repository.nearest('embedding', [1, 0], { limit: 1 }),
    ).rejects.toThrow('vectors of 3 numbers, not 2');
    await expect(
      repository.insert({ title: 'odd', embedding: [1, Number.NaN, 0] }),
    ).rejects.toThrow('only finite numbers');
    expect(() => vector(0)).toThrow(RangeError);
    expect(() => vector(1).default([1])).toThrow('defaultFn()');
    await expect(
      // @ts-expect-error title holds no vectors
      repository.nearest('title', [1], { limit: 1 }),
    ).rejects.toThrow('takes a vector column, and title is text');
  });

  it('builds an index that nearest() can use', async () => {
    const db = await seeded();
    expect(await db.schemaChanges(tables)).toEqual([]);
    const plan = await db.transaction(async () => {
      await db.query(sql`set local enable_seqscan = off`);
      return db.many(
        sql`explain select id, embedding <=> ${'[1,0,0]'} as distance from notes where embedding is not null order by distance asc nulls last limit 1`,
      );
    });
    expect(JSON.stringify(plan)).toContain(
      'Index Scan using notes_embedding_idx',
    );
  });

  it('rebuilds the index when the distance changes', async () => {
    const db = await start();
    const changed = table('notes', {
      id: id(),
      title: text(),
      authorId: integer().default(1),
      embedding: vector(3, { distance: 'dot' }).nullable().index(),
      color: vector(2).defaultFn(() => [0, 0]),
      taste: vector(4).defaultFn(() => [1, 1, 1, 1]),
      deletedAt: deletedAt(),
    });
    const changes = await db.schemaChanges([
      authors,
      relations(
        { changed, authors },
        { changed: (r) => ({ author: r.one('authors', 'authorId') }) },
      ).changed,
    ]);
    expect(postgresSchema.render(changes).statements).toEqual([
      'create extension if not exists vector',
      'drop index "notes_embedding_idx"',
      'alter table "notes" alter column "taste" type vector(4) using "taste"::vector(4)',
      'create index "notes_embedding_idx" on "notes" using hnsw ("embedding" vector_ip_ops)',
    ]);
  });

  it('reads migrations with vectors back in memory', async () => {
    await start();
    const { tables: read } = await migratedSchema(directories[0], undefined);
    const embedding = read
      .find(({ name }) => name === 'notes')
      ?.columns.find(({ name }) => name === 'embedding');
    expect(embedding?.type).toBe('vector(3)');
  });

  it('reads them where the extension has a schema of its own', async () => {
    await start();
    await pglite.exec(
      'drop schema public cascade; create schema public; create schema extensions; create extension vector schema extensions;',
    );
    const { tables: read } = await migratedSchemaAt(url, directories[0]);
    await pglite.exec('drop schema extensions cascade');
    expect(read.map(({ name }) => name)).toContain('notes');
  });

  it('indexes only what PostgreSQL can', () => {
    const describing = (columns: Parameters<typeof table>[1]) => () =>
      schemaChanges(
        [table('t', { id: id(), ...columns })],
        { tables: [], views: [] },
        postgresSchema,
      );
    expect(describing({ v: vector(2001).index() })).toThrow('up to 2000');
    expect(describing({ v: vector(3).unique() })).toThrow('neither be unique');
  });
});
