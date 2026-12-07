import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  type AnyTable,
  describeTables,
  gte,
  id,
  ilike,
  integer,
  type Loaded,
  relations,
  type Repository,
  type Row,
  table,
  text,
  uuid,
} from '../index.js';

const users = table('users', { id: id(), name: text() });
const tags = table('tags', { slug: text().primaryKey(), name: text() });
const postTable = table('posts', {
  id: uuid().primaryKey(),
  authorId: integer(),
  editorId: integer().nullable(),
  authorName: text(),
  tagSlug: text().nullable(),
  parentId: uuid().nullable(),
});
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

const posts = relations(postTable, (r) => ({
  author: r.one(users, 'authorId', { onDelete: 'cascade' }),
  editor: r.one(users, 'editorId'),
  byName: r.one(users, 'authorName', 'name', { foreignKey: false }),
  tag: r.one(tags, 'tagSlug'),
  parent: r.one(postTable, 'parentId'),
  comments: r.many(comments, 'postId'),
  pairs: r.many(pairs, 'a', 'editorId'),
}));

describe('relation keys', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('accept only columns that hold the same values as the other side', () => {
    const declare = (): unknown =>
      relations(postTable, (r) => ({
        // @ts-expect-error authorName is text, users' primary key an integer.
        a: r.one(users, 'authorName'),
        // @ts-expect-error users has no column nope.
        b: r.one(users, 'nope'),
        // @ts-expect-error users.name is text, authorId an integer.
        c: r.one(users, 'authorId', 'name'),
        // @ts-expect-error postNumber is an integer, posts' primary key a uuid.
        d: r.many(comments, 'postNumber'),
        // @ts-expect-error pairs has a composite primary key, so to is needed.
        e: r.one(pairs, 'authorId'),
        // @ts-expect-error comments has no column nope.
        f: r.many(comments, 'nope'),
        // @ts-expect-error onDelete takes a referential action.
        g: r.one(users, 'authorId', { onDelete: 'drop' }),
      }));
    expectTypeOf(declare).toBeFunction();
  });

  it('declare foreign keys from one(), unless foreignKey is false', () => {
    const schema = describeTables([posts, users, tags, comments, pairs], {
      column: (_, { name }) => ({
        name,
        type: 'any',
        nullable: false,
        default: undefined,
        identity: false,
      }),
    });
    const keys = schema.tables
      .find((described) => described.name === 'posts')
      ?.foreignKeys.map((key) => [key.columns, key.table, key.onDelete]);
    expect(keys).toEqual([
      [['author_id'], 'users', 'cascade'],
      [['editor_id'], 'users', 'no action'],
      [['tag_slug'], 'tags', 'no action'],
      [['parent_id'], 'posts', 'no action'],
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
});
