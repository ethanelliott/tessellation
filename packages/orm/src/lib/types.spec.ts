import { describe, expect, expectTypeOf, it } from 'vitest';

import type { TableSchema } from '../dialect.js';
import {
  type AnyTable,
  type Column,
  gte,
  id,
  ilike,
  index,
  type Insert,
  integer,
  type Loaded,
  relations,
  type Repository,
  type Row,
  table,
  text,
  unique,
  uuid,
} from '../index.js';
import type { IndexColumn, KeyColumns } from './indexes.js';
import { describeTables } from './schema/schema.js';

const users = table('users', { id: id(), name: text() });
const tags = table('tags', { slug: text().primaryKey(), name: text() });
const postTable = table(
  'posts',
  {
    id: uuid().primaryKey(),
    authorId: integer(),
    editorId: integer().nullable(),
    authorName: text(),
    tagSlug: text().nullable(),
    parentId: uuid().nullable(),
  },
  {
    indexes: (c) => [
      index(c.editorId, c.authorId.desc()),
      unique(c.tagSlug).where(`${c.tagSlug.sql} is not null`),
    ],
  },
);
const comments = table('comments', {
  id: id(),
  postId: uuid(),
  postNumber: integer(),
});
const pairs = table(
  'pairs',
  { a: integer(), b: integer() },
  { primaryKey: (c) => [c.a, c.b] },
);

const { posts } = relations(
  { posts: postTable, users, tags, comments, pairs },
  {
    posts: (r) => ({
      author: r.one('users', 'authorId', { onDelete: 'cascade' }),
      editor: r.one('users', 'editorId'),
      byName: r.one('users', 'authorName', 'name', { foreignKey: false }),
      tag: r.one('tags', 'tagSlug'),
      parent: r.one('posts', 'parentId', { index: false }),
      comments: r.many('comments', 'postId'),
      pairs: r.many('pairs', 'a', 'editorId'),
    }),
  },
);

function describedPosts(): TableSchema {
  const schema = describeTables([posts, users, tags, comments, pairs], {
    column: (_, { name }) => ({
      name,
      type: 'any',
      nullable: false,
      default: undefined,
      identity: false,
    }),
  });
  const described = schema.tables.find((found) => found.name === 'posts');
  if (described === undefined) {
    throw new Error('posts is not described');
  }
  return described;
}

describe('relation keys', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('accept only columns that hold the same values as the other side', () => {
    const declare = (): unknown =>
      relations(
        { postTable, users, comments, pairs, tags },
        {
          postTable: (r) => ({
            // @ts-expect-error authorName is text, users' primary key an integer.
            a: r.one('users', 'authorName'),
            // @ts-expect-error users has no column nope.
            b: r.one('users', 'nope'),
            // @ts-expect-error users.name is text, authorId an integer.
            c: r.one('users', 'authorId', 'name'),
            // @ts-expect-error postNumber is an integer, posts' primary key a uuid.
            d: r.many('comments', 'postNumber'),
            // @ts-expect-error pairs has a composite primary key, so to is needed.
            e: r.one('pairs', 'authorId'),
            // @ts-expect-error comments has no column nope.
            f: r.many('comments', 'nope'),
            // @ts-expect-error onDelete takes a referential action.
            g: r.one('users', 'authorId', { onDelete: 'drop' }),
            h: r.manyToMany('tags', 'postTable', {
              // @ts-expect-error authorId is an integer, posts' primary key a uuid.
              from: 'authorId',
              to: 'tagSlug',
            }),
            // @ts-expect-error relations() was given no table nope.
            i: r.one('nope', 'authorId'),
          }),
        },
      ).postTable;
    expectTypeOf(declare).toBeFunction();
  });

  it('declare foreign keys from one(), unless foreignKey is false', () => {
    const keys = describedPosts().foreignKeys.map((key) => [
      key.columns,
      key.table,
      key.onDelete,
    ]);
    expect(keys).toEqual([
      [['author_id'], 'users', 'cascade'],
      [['editor_id'], 'users', 'no action'],
      [['tag_slug'], 'tags', 'no action'],
      [['parent_id'], 'posts', 'no action'],
    ]);
  });
});

describe('writes', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('return the columns named in select, or else whole rows', () => {
    type Users = Repository<typeof users>;
    const write = async (repository: Users): Promise<void> => {
      const values = { name: 'Ada' };
      const where = { id: 1 };
      const whole = await repository.update(where, values);
      expectTypeOf(whole).toEqualTypeOf<Row<typeof users>[]>();
      const one = await repository.updateOne(where, values, { missing: 'No.' });
      expectTypeOf(one).toEqualTypeOf<Row<typeof users>>();
      const id = await repository.insert(values, { select: ['id'] });
      expectTypeOf(id).toEqualTypeOf<{ id: number }>();
      // @ts-expect-error users has no column nope.
      await repository.insert(values, { select: ['nope'] });
    };
    const whole = async <T extends AnyTable>(
      repository: Repository<T>,
      values: Insert<T>,
    ): Promise<Row<T>> => repository.insert(values);
    interface Inserts<T extends AnyTable> {
      insertMany: (values: readonly Insert<T>[]) => Promise<Row<T>[]>;
    }
    const narrowed = <T extends AnyTable>(
      repository: Repository<T>,
    ): Inserts<T> => repository;
    expectTypeOf([write, whole, narrowed]).toBeArray();
  });
});

describe('indexes', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('accept only the columns of their own table', () => {
    const declare = (foreign: IndexColumn<{ z: Column<string> }>): unknown => [
      table(
        'a',
        { x: integer() },
        {
          // @ts-expect-error users.name is a column of another table.
          indexes: (c) => [index(c.x, users.name)],
        },
      ),
      table(
        'b',
        { x: integer() },
        {
          // @ts-expect-error foreign belongs to another table's indexes.
          indexes: (c) => [index(c.x, foreign)],
        },
      ),
      table(
        'c',
        { x: integer() },
        {
          // @ts-expect-error an index needs a column.
          indexes: () => [index()],
        },
      ),
      table(
        'd',
        { x: integer() },
        {
          // @ts-expect-error bitmap is not an index method.
          indexes: (c) => [index(c.x).using('bitmap')],
        },
      ),
      table(
        'e',
        { x: integer() },
        {
          // @ts-expect-error users.id is a column of another table.
          primaryKey: () => [users.id],
        },
      ),
    ];
    expectTypeOf(declare).toBeFunction();
    expectTypeOf<KeyColumns<{ x: Column<number> }>['x']>().not.toHaveProperty(
      'desc',
    );
  });

  it('describe order, predicate and method, and index the columns of one()', () => {
    const indexes = describedPosts().indexes.map((described) => [
      described.name,
      described.columns,
      described.descending,
      described.predicate,
    ]);
    expect(indexes).toEqual([
      [
        'posts_editor_id_author_id_idx',
        ['editor_id', 'author_id'],
        ['author_id'],
        undefined,
      ],
      [
        expect.stringMatching(/^posts_tag_slug_[0-9a-f]{8}_key$/),
        ['tag_slug'],
        [],
        '"tag_slug" is not null',
      ],
      ['posts_author_id_idx', ['author_id'], [], undefined],
      ['posts_author_name_idx', ['author_name'], [], undefined],
      ['posts_tag_slug_idx', ['tag_slug'], [], undefined],
    ]);
  });
});

describe('queries', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('reject columns, values and relations the tables do not have', () => {
    const query = (repository: Repository<typeof posts>): void => {
      // @ts-expect-error posts has no relation nope.
      void repository.find({ with: { author: true, nope: true } });
      // @ts-expect-error authorId is an integer.
      void repository.find({ where: { authorId: 'x' } });
      // @ts-expect-error like is for text.
      void repository.find({ where: { authorId: ilike('x') } });
      // @ts-expect-error authorId is an integer.
      void repository.find({ where: { authorId: gte('x') } });
      // @ts-expect-error authorId is not nullable.
      void repository.find({ where: { authorId: null } });
      // @ts-expect-error posts has no column title.
      void repository.find({ where: { title: 'x' } });
      const options = {
        where: { authorId: 1 },
        with: { author: true },
      } as const;
      // @ts-expect-error findOne() takes its conditions first, also from a variable.
      void repository.findOne(options);
      void repository.findOne(options.where, { with: options.with });
      void repository.find(options);
      // @ts-expect-error posts has no column title.
      void repository.find({ orderBy: { title: 'asc' } });
      // @ts-expect-error asc or desc.
      void repository.find({ orderBy: { authorId: 'up' } });
      // @ts-expect-error authorName is required.
      void repository.insert({ id: 'x', authorId: 1 });
      // @ts-expect-error posts has no column title.
      void repository.update({ id: 'x' }, { title: 'x' });
      void repository.upsert(
        { id: 'x', authorId: 1, authorName: 'a' },
        // @ts-expect-error posts has no column title.
        { conflict: ['title'] },
      );
      void repository.find({ where: { editorId: null, tagSlug: ilike('a%') } });
    };
    expectTypeOf(query).toBeFunction();
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('type loaded relations by the nullability of their keys', () => {
    type Found = Loaded<
      typeof posts,
      { author: true; editor: true; parent: true; comments: true }
    >;
    expectTypeOf<Found['author']>().toEqualTypeOf<Row<typeof users>>();
    expectTypeOf<Found['editor']>().toEqualTypeOf<Row<typeof users> | null>();
    expectTypeOf<Found['parent']>().toEqualTypeOf<Row<
      typeof postTable
    > | null>();
    expectTypeOf<Found['comments']>().toEqualTypeOf<Row<typeof comments>[]>();
    expectTypeOf<typeof posts>().toExtend<AnyTable>();
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('type nested relations, and reject ones their tables do not have', () => {
    const noteTable = table('notes', {
      id: id(),
      postId: uuid(),
      by: integer(),
    });

    const { nested } = relations(
      { notes: noteTable, nested: postTable, users },
      {
        notes: (r) => ({ writer: r.one('users', 'by') }),
        nested: (r) => ({
          editor: r.one('users', 'editorId'),
          notes: r.many('notes', 'postId'),
        }),
      },
    );
    const query = async (
      repository: Repository<typeof nested>,
    ): Promise<void> => {
      const [post] = await repository.find({
        with: {
          editor: { select: ['name'] },
          notes: {
            select: ['by'],
            orderBy: { id: 'desc' },
            with: { writer: true },
          },
        },
      });
      expectTypeOf(post.editor).toEqualTypeOf<{ name: string } | null>();
      expectTypeOf(post.notes[0].by).toEqualTypeOf<number>();
      expectTypeOf(post.notes[0].writer).toEqualTypeOf<Row<typeof users>>();
      expectTypeOf(post.notes[0]).not.toHaveProperty('postId');
      // @ts-expect-error notes has no relation nope.
      void repository.find({ with: { notes: { with: { nope: true } } } });
      void repository.find({
        // @ts-expect-error notes has no relation nope, beside one it has.
        with: { notes: { with: { writer: true, nope: true } } },
      });
      // @ts-expect-error notes has no column title.
      void repository.find({ with: { notes: { select: ['title'] } } });
      // @ts-expect-error where is for many() relations.
      void repository.find({ with: { editor: { with: {}, where: {} } } });
    };
    expectTypeOf(query).toBeFunction();
    expectTypeOf(nested).toExtend<AnyTable>();
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('follow relations that go both ways, as deep as a query asks', () => {
    const group = relations(
      {
        writers: table('writers', { id: id(), name: text() }),
        books: table('books', {
          id: id(),
          writerId: integer(),
          sequelTo: integer().nullable(),
        }),
      },
      {
        writers: (r) => ({ books: r.many('books', 'writerId') }),
        books: (r) => ({
          writer: r.one('writers', 'writerId'),
          sequel: r.one('books', 'sequelTo'),
        }),
      },
    );
    const query = async (
      repository: Repository<typeof group.writers>,
    ): Promise<void> => {
      const [found] = await repository.find({
        where: { books: { some: { writer: { books: { none: { id: 1 } } } } } },
        with: {
          books: { with: { writer: { with: { books: true } }, sequel: true } },
        },
      });
      const [book] = found.books;
      expectTypeOf(book.writer.books[0].writerId).toEqualTypeOf<number>();
      expectTypeOf(book.sequel).toEqualTypeOf<Row<typeof group.books> | null>();
      void repository.find({
        // @ts-expect-error name is text.
        where: { books: { some: { writer: { name: 1 } } } },
      });
    };
    expectTypeOf(query).toBeFunction();
    expectTypeOf(group.books).toExtend<AnyTable>();
    // @ts-expect-error relations() was given no table nope.
    const declare = (): unknown => relations({ users }, { nope: () => ({}) });
    expectTypeOf(declare).toBeFunction();
  });
});
