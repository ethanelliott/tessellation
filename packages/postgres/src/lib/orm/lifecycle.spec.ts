import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import {
  anyOf,
  count,
  deletedAt,
  endsWith,
  gt,
  id,
  includes,
  index,
  type Insert,
  integer,
  lt,
  relations,
  type Row,
  RowNotFoundError,
  StaleRowError,
  startsWith,
  table,
  text,
  updatedAt,
  version,
} from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { Database, provideDatabase } from '../../index.js';
import { postgresSchema } from './schema-dialect.js';
import { migratedSchemaAt } from './scratch.js';

const authors = table('authors', {
  id: id(),
  name: text(),
  deletedAt: deletedAt(),
});

const noteTable = table(
  'notes',
  {
    id: id(),
    slug: text().unique(),
    body: text(),
    views: integer().default(0),
    authorId: integer(),
    version: version(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  { indexes: (c) => [index(c.authorId).where(`${c.deletedAt.sql} is null`)] },
);

const tags = table('tags', { id: id(), name: text(), deletedAt: deletedAt() });

const noteTags = table(
  'note_tags',
  { noteId: integer(), tagId: integer(), deletedAt: deletedAt() },
  { primaryKey: (c) => [c.noteId, c.tagId] },
);

const { notes, writers } = relations(
  { notes: noteTable, writers: authors, tags, noteTags },
  {
    notes: (r) => ({
      author: r.one('writers', 'authorId'),
      tags: r.manyToMany('tags', 'noteTags', { from: 'noteId', to: 'tagId' }),
    }),
    writers: (r) => ({
      notes: r.many('notes', 'authorId'),
    }),
  },
);

const tables = [writers, notes, tags, noteTags];

const apps: Application[] = [];
const directories: string[] = [];
let pglite: PGlite;
let server: PGLiteSocketServer;
let url: string;

beforeAll(async () => {
  pglite = await PGlite.create();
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
  const directory = mkdtempSync(join(tmpdir(), 'orm-lifecycle-'));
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

async function seeded(db: Database): Promise<Row<typeof noteTable>[]> {
  const [ada] = await db.from(authors).insertMany([{ name: 'Ada' }]);
  return db.from(notes).insertMany(
    ['one', 'two', 'three'].map((slug) => ({
      slug,
      body: slug,
      authorId: ada.id,
    })),
  );
}

it("takes every time from the database, whatever the application's clock says", async () => {
  const db = await start();
  const [inserted] = await seeded(db);
  const repository = db.from(notes);
  const databaseTime = new Date('2001-01-01T00:00:00.000Z');
  await pglite.exec(`
    create function public.clock_timestamp() returns timestamptz
      language sql as $$ select timestamptz '${databaseTime.toISOString()}' $$;
    set search_path = public, pg_catalog;
  `);

  try {
    const [updated] = await repository.update({ slug: 'one' }, { body: 'x' });
    const upserted = await repository.upsert(
      { slug: 'one', body: 'y', authorId: inserted.authorId },
      { conflict: ['slug'] },
    );
    await repository.delete({ slug: 'one' });
    const [deleted] = await repository
      .withDeleted()
      .find({ where: { slug: 'one' } });
    const [restored] = await repository.restore({ slug: 'one' });

    expect([
      updated.updatedAt,
      upserted.updatedAt,
      deleted.deletedAt,
      deleted.updatedAt,
      restored.updatedAt,
    ]).toEqual(Array.from({ length: 5 }, () => databaseTime));
  } finally {
    await pglite.exec('reset search_path');
  }
});

describe('deletedAt()', () => {
  it('marks rows as deleted and leaves them out until they are restored', async () => {
    const db = await start();
    const [one, two] = await seeded(db);
    const repository = db.from(notes);
    const old = new Date('2020-01-01T00:00:00.000Z');
    await repository.update({ slug: 'one' }, { updatedAt: old });

    expect(await repository.delete({ slug: anyOf(['one', 'two']) })).toBe(2);
    expect(await repository.delete({ slug: 'one' })).toBe(0);

    const slugs = await repository.find({ select: ['slug'] });
    expect(slugs).toEqual([{ slug: 'three' }]);
    expect(await repository.count()).toBe(1);
    expect(await repository.count({ or: [{ id: one.id }, { id: 3 }] })).toBe(1);
    expect(await repository.exists({ slug: 'one' })).toBe(false);
    expect((await repository.page({ limit: 5 })).items).toHaveLength(1);
    expect(await repository.aggregate({ select: { all: count() } })).toEqual([
      { all: 1 },
    ]);
    const streamed: string[] = [];
    for await (const { slug } of repository.stream()) {
      streamed.push(slug);
    }
    expect(streamed).toEqual(['three']);
    expect(await repository.update({ slug: 'one' }, { body: 'x' })).toEqual([]);
    expect(await repository.increment({ slug: 'one' }, { views: 1 })).toEqual(
      [],
    );

    const everything = repository.withDeleted();
    expect(await everything.count()).toBe(3);
    const deleted = await everything.findOne({ slug: 'one' });
    expect(deleted?.deletedAt).toBeInstanceOf(Date);
    expect(deleted?.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    expect(await everything.delete({ slug: 'one' })).toBe(0);
    expect(await everything.findOne({ slug: 'one' })).toEqual(deleted);

    const restored = await repository.restore({
      slug: anyOf(['one', 'three']),
    });
    expect(restored).toMatchObject([{ slug: 'one', deletedAt: null }]);
    expect(await repository.count()).toBe(2);

    const later = new Date(Date.now() + 60_000);
    expect(await repository.purge({ deletedAt: lt(later) })).toBe(1);
    expect(await everything.exists({ id: two.id })).toBe(false);
    await expect(repository.purge({})).rejects.toThrow('names the rows');
    await expect(repository.restore({})).rejects.toThrow('names the rows');
  });

  it('leaves deleted rows out of relations to many, but not to one', async () => {
    const db = await start();
    await seeded(db);
    const labels = await db
      .from(tags)
      .insertMany([{ name: 'a' }, { name: 'b' }, { name: 'c' }]);
    await db
      .from(noteTags)
      .insertMany(labels.map((tag) => ({ noteId: 3, tagId: tag.id })));
    await db.from(notes).delete({ slug: 'one' });
    await db.from(tags).delete({ name: 'a' });
    await db.from(noteTags).delete({ tagId: labels[1].id });

    const writer = await db
      .from(writers)
      .findOne(
        {},
        { with: { notes: { select: ['slug'], with: { tags: true } } } },
      );
    expect(writer?.notes).toMatchObject([
      { slug: 'two', tags: [] },
      { slug: 'three', tags: [{ name: 'c' }] },
    ]);
    const some = (name: string): Promise<number> =>
      db.from(notes).count({ tags: { some: { name } } });
    expect(await Promise.all([some('a'), some('b'), some('c')])).toEqual([
      0, 0, 1,
    ]);
    const written = db.from(writers);
    expect(await written.count({ notes: { some: { slug: 'one' } } })).toBe(0);
    expect(await written.count({ notes: { every: { id: gt(1) } } })).toBe(1);

    const everything = await db
      .from(writers)
      .withDeleted()
      .findOne(
        { notes: { some: { slug: 'one' } } },
        { with: { notes: { with: { tags: true } } } },
      );
    expect(everything?.notes.map((note) => note.tags.length)).toEqual([
      0, 0, 3,
    ]);

    await db.from(authors).delete({ name: 'Ada' });
    const orphan = await db
      .from(notes)
      .findOne({ author: { name: 'Ada' } }, { with: { author: true } });
    expect(orphan?.author.name).toBe('Ada');
    expect(await db.from(notes).count({ author: { deletedAt: null } })).toBe(0);
  });

  it('restores a deleted row that an upsert writes', async () => {
    const db = await start();
    await seeded(db);
    const repository = db.from(notes);
    await repository.delete({ slug: 'one' });
    const row = { slug: 'one', body: 'again', authorId: 1 };
    const stored = await repository.upsert(row, { conflict: ['slug'] });
    expect(stored).toMatchObject({ id: 1, body: 'again', deletedAt: null });
    await repository.delete({ slug: 'one' });
    const kept = await repository.upsert(
      { ...row, body: 'ignored' },
      { conflict: ['slug'], update: [] },
    );
    expect(kept).toMatchObject({ body: 'again', deletedAt: null });
  });
});

describe('version()', () => {
  it('counts every write, whatever value it is given', async () => {
    const db = await start();
    const [note] = await seeded(db);
    const repository = db.from(notes);
    expect(note.version).toBe(1);
    const where = { slug: 'one' };
    const versions = [
      await repository.update(where, { body: 'x', version: 1 }),
      await repository.increment(where, { views: 1, version: 7 }),
      [
        await repository.upsert(
          { slug: 'one', body: 'y', authorId: 1, version: 1 },
          { conflict: ['slug'] },
        ),
      ],
      (await repository.delete(where), await repository.restore(where)),
    ].map(([row]) => row.version);
    expect(versions).toEqual([2, 3, 4, 6]);
    await expect(repository.update(where, { version: 9 })).rejects.toThrow(
      'at least one column',
    );
  });

  it('updates a row only as it was read', async () => {
    const db = await start();
    await seeded(db);
    const repository = db.from(notes);
    const read = await repository.findOne({ slug: 'one' });
    const mine = { ...read, body: 'mine' };
    const stored = await repository.updateUnchanged(mine, mine);
    expect(stored).toMatchObject({ body: 'mine', version: 2 });

    const late = repository.updateUnchanged(mine, { body: 'late' });
    await expect(late).rejects.toBeInstanceOf(StaleRowError);
    await expect(late).rejects.toThrow('The notes row was changed');
    const results = await Promise.allSettled(
      ['a', 'b', 'c'].map((body) =>
        repository.updateUnchanged(stored, { body }),
      ),
    );
    const updated = results.filter(({ status }) => status === 'fulfilled');
    expect(updated).toHaveLength(1);
    await expect(
      repository.updateUnchanged({ id: 1 }, { body: 'x' }),
    ).rejects.toThrow("needs the row's version");
  });
});

describe('select of a write', () => {
  it('returns only the columns it names, from every write', async () => {
    const db = await start();
    const repository = db.from(notes);
    const [{ id: authorId }] = await db
      .from(authors)
      .insertMany([{ name: 'Ada' }], { select: ['id'] });
    const note = (slug: string, body = slug): Insert<typeof noteTable> => ({
      slug,
      body,
      authorId,
    });
    const where = { slug: 'one' };
    const conflict = ['slug'] as const;

    expect(
      await repository.insert(note('one'), { select: ['slug', 'version'] }),
    ).toEqual({ slug: 'one', version: 1 });
    expect(
      await repository.insertOrIgnore([note('one'), note('two')], {
        conflict,
        select: ['slug'],
      }),
    ).toEqual([{ slug: 'two' }]);
    expect(
      await repository.upsertMany([note('one', 'new'), note('three')], {
        conflict,
        select: ['slug', 'version'],
      }),
    ).toEqual([
      { slug: 'one', version: 2 },
      { slug: 'three', version: 1 },
    ]);
    expect(
      await repository.upsert(note('one'), { conflict, select: ['version'] }),
    ).toEqual({ version: 3 });
    expect(
      await repository.update(where, { body: 'b' }, { select: ['version'] }),
    ).toEqual([{ version: 4 }]);
    expect(
      await repository.updateOne(where, { views: 1 }, { select: ['views'] }),
    ).toEqual({ views: 1 });
    expect(
      await repository.updateOne(where, {}, { select: ['version'] }),
    ).toEqual({ version: 5 });
    expect(
      await repository.increment(where, { views: 2 }, { select: ['views'] }),
    ).toEqual([{ views: 3 }]);
    const read = await repository.get(where);
    expect(
      await repository.updateUnchanged(
        read,
        { body: 'c' },
        { select: ['body'] },
      ),
    ).toEqual({ body: 'c' });
    await repository.delete(where);
    expect(await repository.restore(where, { select: ['slug'] })).toEqual([
      { slug: 'one' },
    ]);
  });

  it('needs a column', async () => {
    const db = await start();

    await expect(
      db.from(authors).insert({ name: 'Ada' }, { select: [] }),
    ).rejects.toThrow('select needs at least one column');
    expect(await db.from(authors).count()).toBe(0);
  });
});

describe('one row', () => {
  it('is read, changed and deleted by a unique key', async () => {
    const db = await start();
    const [one] = await seeded(db);
    const repository = db.from(notes);

    await expect(
      repository.get(
        { slug: 'one' },
        { select: ['id'], with: { author: true } },
      ),
    ).resolves.toEqual({
      id: one.id,
      author: expect.objectContaining({ name: 'Ada' }),
    });
    await expect(
      repository.updateOne({ id: one.id }, { body: 'x' }),
    ).resolves.toMatchObject({ body: 'x', version: 2 });
    await expect(
      repository.updateOne({ id: one.id }, {}),
    ).resolves.toMatchObject({ body: 'x', version: 2 });
    await repository.deleteOne({ slug: 'one' });

    for (const missing of [
      repository.get({ id: one.id }),
      repository.updateOne({ id: one.id }, { body: 'y' }),
      repository.updateOne({ id: one.id }, {}),
      repository.deleteOne({ id: one.id }),
    ]) {
      await expect(missing).rejects.toBeInstanceOf(RowNotFoundError);
    }
  });
});

describe('text conditions', () => {
  it('take every character literally, and ignore case', async () => {
    const db = await start();
    const [{ authorId }] = await seeded(db);
    const repository = db.from(notes);
    const bodies = ['100% Wool', '100 wool', 'a_b', 'aXb', String.raw`C:\Temp`];
    await repository.insertMany(
      bodies.map((body, index) => ({ slug: `s${index}`, body, authorId })),
    );
    const bodiesOf = async (
      body: ReturnType<typeof includes>,
    ): Promise<string[]> =>
      (await repository.find({ where: { body }, orderBy: { id: 'asc' } })).map(
        (note) => note.body,
      );

    expect(await bodiesOf(includes('0% w'))).toEqual(['100% Wool']);
    expect(await bodiesOf(includes('_'))).toEqual(['a_b']);
    expect(await bodiesOf(includes(String.raw`:\t`))).toEqual([bodies[4]]);
    expect(await bodiesOf(startsWith('100'))).toEqual(bodies.slice(0, 2));
    expect(await bodiesOf(endsWith('WOOL'))).toEqual(bodies.slice(0, 2));
  });
});
