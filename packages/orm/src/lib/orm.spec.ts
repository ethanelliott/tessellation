import { describe, expect, expectTypeOf, it } from 'vitest';

import type { Executor, QueryDialect } from '../dialect.js';
import {
  anyOf,
  type AnyTable,
  avg,
  between,
  count,
  countDistinct,
  createdAt,
  CursorError,
  deletedAt,
  encrypted,
  endsWith,
  factory,
  gt,
  gte,
  id,
  ilike,
  includes,
  type Insert,
  integer,
  json,
  like,
  type Loaded,
  matching,
  max,
  min,
  ne,
  oneOf,
  optional,
  relations,
  Repository,
  type Row,
  RowNotFoundError,
  startsWith,
  sum,
  table,
  text,
  timestamp,
  unique,
  type Update,
  updatedAt,
  uuid,
  vector,
  type Where,
} from '../index.js';
import type { SqlFragment, SqlTag } from './dialect.js';
import { metaOf } from './table.js';

class Fragment implements SqlFragment {
  constructor(
    readonly text: string,
    readonly values: readonly unknown[],
  ) {}
}

const sql: SqlTag<Fragment> = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]): Fragment => {
    let [text] = strings;
    const collected: unknown[] = [];
    values.forEach((value, index) => {
      if (value instanceof Fragment) {
        text += value.text;
        collected.push(...value.values);
      } else {
        text += '?';
        collected.push(value);
      }
      text += strings[index + 1] ?? '';
    });
    return new Fragment(text, collected);
  },
  {
    identifier: (name: string) => new Fragment(`"${name}"`, []),
    unsafe: (text: string) => new Fragment(text, []),
    join: (fragments: readonly Fragment[], separator?: Fragment) =>
      new Fragment(
        fragments
          .map((fragment) => fragment.text)
          .join(separator?.text ?? ', '),
        fragments.flatMap((fragment) => fragment.values),
      ),
  },
);

const dialect: QueryDialect<Fragment> = {
  name: 'test',
  sql,
  now: 'clock()',
  noLimit: '-1',
  toDriver: (_, value) => value,
  fromDriver: (_, value) => value,
  search: (columns, { text }) => ({
    matches: sql`(${sql.join(columns)}) matches ${text}`,
    rank: sql`rank(${text})`,
  }),
  distance: (_, name, to) => sql`distance(${name}, ${to})`,
  compareLists: (operator, column, list) =>
    sql`${column} ${sql.unsafe(operator)} ${list}`,
  jsonValue: ({ column, path }) => sql`${column} -> ${path.join('.')}`,
  compareJsonLists: (operator, { column }, list) =>
    sql`${column} ${sql.unsafe(operator)} ${list}`,
};

const users = table('users', {
  id: uuid().primaryKey(),
  displayName: text(),
  role: oneOf(['cook', 'admin']).default('cook'),
});

const recipeTable = table('recipes', {
  id: id(),
  name: text(),
  servings: integer().default(2),
  tags: json<string[]>(),
  notes: text().nullable(),
  authorId: uuid(),
  editorId: uuid().nullable(),
  publishedAt: timestamp().nullable(),
  createdAt: createdAt(),
});

const steps = table('steps', {
  id: id(),
  recipeId: integer(),
  text: text(),
});

const { recipes } = relations(
  { recipes: recipeTable, users, steps },
  {
    recipes: (r) => ({
      author: r.one('users', 'authorId'),
      editor: r.one('users', 'editorId', 'id'),
      steps: r.many('steps', 'recipeId'),
    }),
  },
);

interface Settings {
  a?: { b?: number };
}

function recording(
  respond: (query: Fragment) => Record<string, unknown>[] = () => [],
): { executor: Executor<Fragment>; queries: Fragment[] } {
  const queries: Fragment[] = [];
  return {
    queries,
    executor: {
      query: (query) => {
        queries.push(query);
        const rows = respond(query);
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    },
  };
}

describe('types', () => {
  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('infers rows, inserts and updates from the columns', () => {
    expectTypeOf<Row<typeof recipes>>().toEqualTypeOf<{
      id: number;
      name: string;
      servings: number;
      tags: string[];
      notes: string | null;
      authorId: string;
      editorId: string | null;
      publishedAt: Date | null;
      createdAt: Date;
    }>();
    expectTypeOf<Insert<typeof recipes>>().toEqualTypeOf<{
      name: string;
      tags: string[];
      authorId: string;
      id?: number;
      servings?: number;
      notes?: string | null;
      editorId?: string | null;
      publishedAt?: Date | null;
      createdAt?: Date;
    }>();
    expectTypeOf<Row<typeof users>['role']>().toEqualTypeOf<'cook' | 'admin'>();
    expectTypeOf<Update<typeof users>>().toEqualTypeOf<{
      id?: string;
      displayName?: string;
      role?: 'cook' | 'admin';
    }>();
  });

  // eslint-disable-next-line vitest/expect-expect -- the type checker is the assertion.
  it('types loaded relations', () => {
    type WithAll = Loaded<
      typeof recipes,
      { author: true; editor: true; steps: true }
    >;
    expectTypeOf<WithAll['author']>().toEqualTypeOf<Row<typeof users>>();
    expectTypeOf<WithAll['editor']>().toEqualTypeOf<Row<typeof users> | null>();
    expectTypeOf<WithAll['steps']>().toEqualTypeOf<Row<typeof steps>[]>();
    expectTypeOf<Loaded<typeof recipes, { author: true }>>().not.toHaveProperty(
      'steps',
    );
  });
});

describe('Repository', () => {
  it('writes selects with conditions, order and limits', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.find({
      where: {
        authorId: 'u1',
        servings: gte(2),
        notes: null,
        editorId: ne(null),
        name: ilike('%Soup%'),
        or: [{ id: anyOf([1, 2]) }, { id: anyOf([]) }],
        not: { publishedAt: null },
      },
      orderBy: { createdAt: 'desc', name: 'asc' },
      limit: 20,
      offset: 40,
    });

    expect(queries[0]).toEqual(
      new Fragment(
        'select "id", "name", "servings", "tags", "notes", "author_id", "editor_id", "published_at", "created_at" from "recipes" where "author_id" = ? and "servings" >= ? and "notes" is null and "editor_id" is not null and lower("name") like lower(?) and ("id" in (?, ?) or 1 = 0) and not ("published_at" is null) order by "created_at" desc, "name" asc limit ? offset ?',
        ['u1', 2, '%Soup%', 1, 2, 20, 40],
      ),
    );
  });

  it('inserts in as few statements as the columns allow, with computed defaults', async () => {
    const tokens = table('tokens', {
      id: uuid()
        .primaryKey()
        .defaultFn(() => 'generated'),
      label: text().nullable(),
    });
    const { executor, queries } = recording((query) =>
      query.text.startsWith('insert') ? [{ id: 'x', label: null }] : [],
    );
    const repository = new Repository(tokens, dialect, executor);

    await repository.insertMany([
      { label: 'a' },
      { label: 'b' },
      { id: 'mine' },
      {},
    ]);

    expect(queries.map((query) => query.text)).toEqual([
      'insert into "tokens" ("label", "id") values (?, ?), (?, ?) returning "id", "label"',
      'insert into "tokens" ("id") values (?), (?) returning "id", "label"',
    ]);
    expect(queries[0]?.values).toEqual(['a', 'generated', 'b', 'generated']);
  });

  it('refuses unknown columns, and updates or deletes without a where', async () => {
    const repository = new Repository(recipes, dialect, recording().executor);

    await expect(
      repository.insert({ nam: 'typo' } as unknown as Insert<typeof recipes>),
    ).rejects.toThrow('recipes has no column nam.');
    await expect(repository.update({}, { name: 'x' })).rejects.toThrow(
      'update() needs a where',
    );
    await expect(repository.delete({})).rejects.toThrow(
      'delete() needs a where',
    );
    expect(() => table('bad', { or: text() })).toThrow(
      'cannot have a column keyed "or"',
    );
  });

  it('refuses updates and deletes whose nested conditions name no rows', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);
    const absent = optional<number>(undefined);

    for (const where of [
      { id: absent },
      { and: [] },
      { and: [{ id: absent }] },
      { and: [{}, { and: [] }] },
      { or: [{ id: 1 }, {}] },
      { id: absent, and: [{ or: [{}] }] },
    ]) {
      await expect(repository.delete(where)).rejects.toThrow(
        'delete() needs a where',
      );
      await expect(repository.update(where, { name: 'x' })).rejects.toThrow(
        'update() needs a where',
      );
    }
    expect(queries).toEqual([]);
  });

  it('refuses one row or its existence when every condition was left out', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);
    const where = { id: optional<number>(undefined) };

    await expect(repository.findOne(where)).rejects.toThrow(
      'findOne() has no condition left: optional() left out every one of them.',
    );
    await expect(repository.exists(where)).rejects.toThrow(
      'exists() has no condition left',
    );
    expect(queries).toEqual([]);

    await repository.findOne();
    await repository.findOne({}, { orderBy: { id: 'desc' } });
    await repository.exists();
    expect(queries.map((query) => query.text)).toEqual([
      expect.stringMatching(/from "recipes" limit \? offset \?$/),
      expect.stringMatching(
        /from "recipes" order by "id" desc limit \? offset \?$/,
      ),
      'select 1 as found from "recipes" limit 1',
    ]);
  });

  it('refuses undefined in every read, also next to other conditions', async () => {
    const { executor, queries } = recording();
    const missing = undefined;
    const posts = table('posts', {
      id: id(),
      body: text(),
      place: vector(2),
    });
    const repository = new Repository(
      relations(
        {
          dishes: table(
            'dishes',
            { id: id(), name: text() },
            { search: { columns: ['name'] } },
          ),
          steps,
        },
        { dishes: (r) => ({ steps: r.many('steps', 'recipeId') }) },
      ).dishes,
      dialect,
      {
        ...executor,
        async *batches() {
          yield await Promise.resolve([]);
        },
      },
    );
    const where = { id: missing };
    const undefinedId = 'where.id is undefined';

    for (const read of [
      () => repository.find({ where }),
      () => repository.find({ where: { name: 'Soup', id: missing } }),
      () => repository.find({ where: { and: [{}, where] } }),
      () =>
        repository.find({ where: { id: gt(missing as unknown as number) } }),
      () => repository.findOne(where),
      () => repository.get(where),
      () => repository.exists(where),
      () => repository.count(where),
      () => repository.page({ where, limit: 1 }),
      () => repository.aggregate({ where, select: { rows: count() } }),
      () => repository.search('soup', { where }),
      () => repository.stream({ where }).next(),
      () =>
        new Repository(posts, dialect, executor).nearest('place', [1, 2], {
          where,
          limit: 1,
        }),
    ]) {
      await expect(read()).rejects.toThrow(undefinedId);
    }
    expect(queries).toEqual([]);

    const { executor: finding } = recording(() => [{ id: 1, name: 'Soup' }]);
    await expect(
      new Repository(repository.table, dialect, finding).find({
        with: { steps: { where } },
      }),
    ).rejects.toThrow(undefinedId);
  });

  it('says where an undefined condition is, in reads and writes', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);
    const settings = new Repository(
      table('settings', { id: id(), data: json<Settings>() }),
      dialect,
      executor,
    );
    const missing: number | undefined = undefined;

    for (const [where, path] of [
      [{ steps: { some: { id: missing } } }, 'steps.some.id'],
      [{ steps: { none: { not: { id: missing } } } }, 'steps.none.not.id'],
      [{ author: { id: undefined } }, 'author.id'],
      [{ not: { or: [{ id: missing }] } }, 'not.id'],
    ] as const) {
      const message = `where.${path} is undefined, which would match more rows than you asked for. Use optional() if it may be missing.`;
      await expect(repository.find({ where })).rejects.toThrow(message);
      await expect(repository.delete(where)).rejects.toThrow(message);
    }
    const data = matching<Settings>({ a: { b: missing } });
    await expect(settings.find({ where: { data } })).rejects.toThrow(
      'where.data.a.b is undefined',
    );
    await expect(
      settings.delete({ data: matching<Settings>({}) }),
    ).rejects.toThrow('delete() needs a where that names the rows');
    expect(queries).toEqual([]);
  });

  it('leaves out optional() conditions, and groups left with nothing', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);
    const none: string | undefined = undefined;
    const name = optional(none, includes);

    await repository.count({ id: 1, name });
    await repository.count({ id: 1, or: [{ name }, { notes: name }] });
    await repository.count({ id: 1, or: [{ name }, { servings: 2 }] });
    await repository.count({ id: 1, not: { name } });
    await repository.count({ id: 1, steps: { some: { text: name } } });
    await repository.count({ name });
    await repository.count({ name: optional('a', includes) });

    const all = 'select count(*) as count from "recipes"';
    expect(queries.map((query) => query.text)).toEqual([
      `${all} where "id" = ?`,
      `${all} where "id" = ?`,
      `${all} where "id" = ? and ("servings" = ?)`,
      `${all} where "id" = ?`,
      `${all} where "id" = ?`,
      all,
      `${all} where lower("name") like lower(?) escape '\\'`,
    ]);
  });

  it('leaves out optional() conditions within JSON and on groups', async () => {
    const { executor, queries } = recording();
    const settings = new Repository(
      table('settings', { id: id(), data: json<Settings>() }),
      dialect,
      executor,
    );

    await settings.count({
      data: matching<Settings>({ a: { b: optional<number>(undefined) } }),
    });
    await settings.aggregate({
      select: { rows: count() },
      having: { rows: optional<number>(undefined) },
    });

    expect(queries.map((query) => query.text)).toEqual([
      'select count(*) as count from "settings"',
      'select count(*) as "rows" from "settings"',
    ]);
  });

  it('takes the text of includes(), startsWith() and endsWith() literally', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.count({ name: includes('50%_\\') });
    await repository.count({ name: startsWith('a') });
    await repository.count({ name: endsWith('z') });

    expect(queries.map((query) => query.values)).toEqual([
      [String.raw`%50\%\_\\%`],
      ['a%'],
      ['%z'],
    ]);
  });

  it('gets, updates and deletes the one row a unique key names', async () => {
    const row = { id: 1, tenant: 'a', slug: 's', email: 'e', deletedAt: null };
    const { executor, queries } = recording(() => [row]);
    const pages = new Repository(
      table(
        'pages',
        {
          id: id(),
          tenant: text(),
          slug: text(),
          email: text().unique(),
          deletedAt: deletedAt(),
        },
        {
          indexes: (c) => [
            unique(c.tenant, c.slug).where(`${c.deletedAt.sql} is null`),
          ],
        },
      ),
      dialect,
      executor,
    );

    await expect(pages.get({ id: 1 })).resolves.toEqual(row);
    await expect(pages.get({ email: 'e', slug: ne('x') })).resolves.toEqual(
      row,
    );
    await expect(pages.get({ tenant: 'a', slug: 's' })).resolves.toEqual(row);
    await expect(pages.updateOne({ id: 1 }, { slug: 't' })).resolves.toEqual(
      row,
    );
    await expect(pages.deleteOne({ id: 1 })).resolves.toBeUndefined();
    const run = queries.length;

    for (const where of [{}, { slug: 's' }, { id: gt(1) }]) {
      await expect(pages.get(where)).rejects.toThrow(
        'get() is about one row, so its where needs the primary key of pages or the columns of a unique index. For the first of several rows, use findOne().',
      );
      await expect(pages.updateOne(where, { slug: 't' })).rejects.toThrow(
        'updateOne() is about one row',
      );
      await expect(pages.deleteOne(where)).rejects.toThrow(
        'deleteOne() is about one row',
      );
    }
    await expect(
      pages.withDeleted().get({ tenant: 'a', slug: 's' }),
    ).rejects.toThrow('get() is about one row');
    expect(queries).toHaveLength(run);
  });

  it('throws RowNotFoundError when there is no such row', async () => {
    const repository = new Repository(recipes, dialect, recording().executor);

    await expect(repository.get({ id: 7 })).rejects.toThrow(
      new RowNotFoundError('recipes'),
    );
    await expect(repository.updateOne({ id: 7 }, {})).rejects.toBeInstanceOf(
      RowNotFoundError,
    );
    await expect(
      repository.deleteOne({ id: 7 }, { missing: 'No such recipe.' }),
    ).rejects.toThrow('No such recipe.');
  });

  it('returns the row as it is when updateOne() has nothing to set', async () => {
    const { executor, queries } = recording(() => [{ id: 1 }]);
    const labels = new Repository(
      table('labels', { id: id(), text: text().nullable() }),
      dialect,
      executor,
    );

    await labels.updateOne({ id: 1 }, { text: undefined });

    expect(queries.map((query) => query.text)).toEqual([
      'select "id", "text" from "labels" where "id" = ?',
    ]);
  });

  it('updates and deletes with nested conditions that name rows', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.delete({ and: [{}, { id: 1 }] });
    await repository.delete({ or: [{ id: 1 }, { id: 2 }] });
    await repository.delete({ or: [] });
    await repository.delete({ not: {} });

    expect(queries.map((query) => query.text)).toEqual([
      'delete from "recipes" where (1 = 1 and "id" = ?)',
      'delete from "recipes" where ("id" = ? or "id" = ?)',
      'delete from "recipes" where 1 = 0',
      'delete from "recipes" where 1 = 0',
    ]);
  });

  it('loads relations in one query each', async () => {
    const { executor, queries } = recording((query) => {
      if (query.text.includes('from "recipes"')) {
        return [
          { id: 1, author_id: 'u1', editor_id: null },
          { id: 2, author_id: 'u1', editor_id: 'u2' },
        ];
      }
      if (query.text.includes('from "users"')) {
        return [
          { id: 'u1', display_name: 'Ada' },
          { id: 'u2', display_name: 'Bo' },
        ];
      }
      return [
        { id: 10, recipe_id: 2, text: 'boil' },
        { id: 11, recipe_id: 2, text: 'serve' },
      ];
    });
    const repository = new Repository(recipes, dialect, executor);

    const found = await repository.find({
      with: { author: true, editor: true, steps: true },
    });

    expect(
      found.map((recipe) => [
        recipe.author.displayName,
        recipe.editor?.displayName ?? null,
        recipe.steps.map((step) => step.text),
      ]),
    ).toEqual([
      ['Ada', null, []],
      ['Ada', 'Bo', ['boil', 'serve']],
    ]);
    expect(queries.slice(1).map((query) => query.values)).toEqual([
      ['u1'],
      ['u2'],
      [1, 2],
    ]);
  });

  it('orders related rows as the query says, or else the relation, and then by the whole primary key', async () => {
    const places = table(
      'places',
      { recipeId: integer(), shelf: integer(), box: text(), rank: integer() },
      { primaryKey: (c) => [c.shelf, c.box] },
    );
    const placeOwners = table('place_owners', {
      id: id(),
      recipeId: integer(),
      userId: uuid(),
    });
    const { stocked } = relations(
      { stocked: recipeTable, places, users, placeOwners },
      {
        stocked: (r) => ({
          ranked: r.many('places', 'recipeId', { orderBy: { rank: 'desc' } }),
          boxed: r.many('places', 'recipeId', 'servings', {
            orderBy: { box: 'desc' },
          }),
          plain: r.many('places', 'recipeId'),
          people: r.manyToMany('users', 'placeOwners', {
            from: 'recipeId',
            to: 'userId',
            orderBy: { displayName: 'asc' },
          }),
        }),
      },
    );
    const { executor, queries } = recording(({ text: query }) => {
      if (query.includes('from "recipes"')) {
        return [{ id: 1, servings: 2 }];
      }
      return query.startsWith('select "recipe_id", "user_id" from')
        ? [{ recipe_id: 1, user_id: 'u1' }]
        : [];
    });
    const repository = new Repository(stocked, dialect, executor);

    await repository.find({ with: { ranked: true, boxed: true, plain: true } });
    await repository.find({ with: { people: true } });
    await repository.find({ with: { ranked: { orderBy: { rank: 'asc' } } } });

    expect(
      queries.flatMap(({ text: query }) => query.split(' order by ')[1] ?? []),
    ).toEqual([
      '"rank" desc, "shelf" asc, "box" asc',
      '"box" desc, "shelf" asc',
      '"shelf" asc, "box" asc',
      '"display_name" asc, "id" asc',
      '"rank" asc, "shelf" asc, "box" asc',
    ]);
    expect(
      () =>
        relations(
          { recipeTable, places },
          {
            recipeTable: (r) => ({
              // @ts-expect-error places has no column nope.
              nope: r.many('places', 'recipeId', { orderBy: { nope: 'asc' } }),
            }),
          },
        ).recipeTable,
    ).toThrow('nope');
  });
});

describe('loading several relations', () => {
  const row = { id: 1, author_id: 'u1', editor_id: 'u2' };

  async function mostAtOnce(inTransaction: boolean): Promise<number> {
    let running = 0;
    let most = 0;
    const executor: Executor<Fragment> = {
      inTransaction,
      query: async ({ text: query }) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running -= 1;
        const rows = query.includes('from "recipes"') ? [row] : [];
        return { rows, rowCount: rows.length };
      },
    };
    const [recipe] = await new Repository(recipes, dialect, executor).find({
      with: { steps: true, author: true, editor: true },
    });
    expect(Object.keys(recipe).slice(-3)).toEqual([
      'steps',
      'author',
      'editor',
    ]);
    return most;
  }

  it('loads them at the same time outside a transaction', async () => {
    expect(await mostAtOnce(false)).toBe(3);
  });

  it('loads them one by one inside one, which has one connection', async () => {
    expect(await mostAtOnce(true)).toBe(1);
  });
});

describe('converting rows', () => {
  it('decides how to convert a column once, and skips nulls', async () => {
    const asked: string[] = [];
    const { executor } = recording(() => [
      { id: 1, display_name: 'ada', role: null },
      { id: 2, display_name: 'bo' },
    ]);
    const decoding: QueryDialect<Fragment> = {
      ...dialect,
      decoder: ({ kind }) => {
        asked.push(kind);
        return kind === 'text'
          ? (value) => String(value).toUpperCase()
          : undefined;
      },
    };
    const repository = new Repository(users, decoding, executor);

    await repository.find();
    const found = await repository.find();

    expect(found).toEqual([
      { id: 1, displayName: 'ADA', role: null },
      { id: 2, displayName: 'BO', role: null },
    ]);
    expect(asked).toHaveLength(3);
  });
});

describe('factory', () => {
  it('builds rows from numbered defaults and overrides, and inserts them', async () => {
    const people = factory(users, (n) => ({
      id: `u${n}`,
      displayName: `User ${n}`,
    }));

    expect(people.build()).toEqual({ id: 'u1', displayName: 'User 1' });
    expect(people.build({ role: 'admin' })).toEqual({
      id: 'u2',
      displayName: 'User 2',
      role: 'admin',
    });
    expect(people.buildMany(2, (n) => ({ displayName: `Cook ${n}` }))).toEqual([
      { id: 'u3', displayName: 'Cook 3' },
      { id: 'u4', displayName: 'Cook 4' },
    ]);
    expect(() => people.buildMany(-1)).toThrow('buildMany() needs');

    const { executor, queries } = recording(() => [
      { id: 'u5', display_name: 'Ada', role: 'cook' },
    ]);
    const db = {
      from: <T extends AnyTable>(target: T) =>
        new Repository(target, dialect, executor),
    };
    expect(await people.create(db, { displayName: 'Ada' })).toEqual({
      id: 'u5',
      displayName: 'Ada',
      role: 'cook',
    });
    expect(queries[0]?.values).toEqual(['u5', 'Ada']);
  });
});

describe('Repository queries', () => {
  it('reads only the columns asked for, plus those relations need', async () => {
    const { executor, queries } = recording((query) =>
      query.text.includes('from "recipes"')
        ? [{ id: 1, name: 'Soup', author_id: 'u1' }]
        : [{ id: 'u1', display_name: 'Ada', role: 'cook' }],
    );
    const repository = new Repository(recipes, dialect, executor);

    const found = await repository.find({
      select: ['name'],
      with: { author: true },
    });

    expect(queries[0]?.text).toBe('select "name", "author_id" from "recipes"');
    expect(found).toEqual([
      {
        name: 'Soup',
        author: { id: 'u1', displayName: 'Ada', role: 'cook' },
      },
    ]);
    expectTypeOf(found).toEqualTypeOf<
      Pick<Loaded<typeof recipes, { author: true }>, 'name' | 'author'>[]
    >();
    expectTypeOf(await repository.find()).toEqualTypeOf<
      // eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- the relations find() loads when none are asked for.
      Loaded<typeof recipes, Record<never, never>>[]
    >();
  });

  it('pages by keyset, continuing after the cursor with the primary key as a tiebreak', async () => {
    const day = new Date('2026-12-01T00:00:00.000Z');
    const { executor, queries } = recording(() => [
      { id: 7, created_at: day },
      { id: 8, created_at: day },
      { id: 9, created_at: day },
    ]);
    const repository = new Repository(recipes, dialect, executor);

    const first = await repository.page({
      select: ['id'],
      where: { authorId: 'u1' },
      orderBy: { createdAt: 'desc' },
      limit: 2,
    });
    expect(first.items).toEqual([{ id: 7 }, { id: 8 }]);
    expect(first.next).toBeTypeOf('string');
    expect(queries[0]).toEqual(
      new Fragment(
        'select "id", "created_at" from "recipes" where "author_id" = ? order by "created_at" desc, "id" asc limit ? offset ?',
        ['u1', 3, 0],
      ),
    );

    await repository.page({
      select: ['id'],
      where: { authorId: 'u1' },
      orderBy: { createdAt: 'desc' },
      limit: 2,
      after: first.next,
    });
    expect(queries[1]).toEqual(
      new Fragment(
        'select "id", "created_at" from "recipes" where ("author_id" = ? and ("created_at" < ? or "created_at" = ? and "id" > ?)) order by "created_at" desc, "id" asc limit ? offset ?',
        ['u1', day, day, 8, 3, 0],
      ),
    );
  });

  it('has no next page when the rows run out, and refuses bad cursors', async () => {
    const repository = new Repository(
      recipes,
      dialect,
      recording(() => [{ id: 1 }]).executor,
    );

    expect((await repository.page({ limit: 5 })).next).toBeUndefined();
    await expect(repository.page({ limit: 5, after: 'nope' })).rejects.toThrow(
      CursorError,
    );
    const other = Buffer.from(
      JSON.stringify({ k: ['name', 'id'], v: ['a', 1] }),
    ).toString('base64url');
    await expect(repository.page({ limit: 5, after: other })).rejects.toThrow(
      'made for another order',
    );
    await expect(repository.page({ limit: 0 })).rejects.toThrow(
      'page() needs a limit of 1 or more',
    );
  });

  it('aggregates over groups, converting the results', async () => {
    const { executor, queries } = recording(() => [
      {
        authorId: 'u1',
        recipes: '3',
        servings: '9',
        average: '3.0',
        newest: new Date(0),
      },
    ]);
    const repository = new Repository(recipes, dialect, executor);

    const rows = await repository.aggregate({
      where: { notes: null },
      groupBy: ['authorId'],
      select: {
        recipes: count(),
        servings: sum('servings'),
        average: avg('servings'),
        newest: max('createdAt'),
        oldest: min('createdAt'),
      },
      orderBy: { recipes: 'desc' },
      limit: 10,
    });

    expect(queries[0]).toEqual(
      new Fragment(
        'select "author_id" as "authorId", count(*) as "recipes", sum("servings") as "servings", avg("servings") as "average", max("created_at") as "newest", min("created_at") as "oldest" from "recipes" where "notes" is null group by "author_id" order by "recipes" desc limit ?',
        [10],
      ),
    );
    expect(rows).toEqual([
      {
        authorId: 'u1',
        recipes: 3,
        servings: 9,
        average: 3,
        newest: new Date(0),
        oldest: null,
      },
    ]);
    expectTypeOf(rows).toEqualTypeOf<
      ({ authorId: string } & {
        recipes: number;
        servings: number | null;
        average: number | null;
        newest: Date | null;
        oldest: Date | null;
      })[]
    >();
  });

  it('refuses aggregates it cannot write', async () => {
    const repository = new Repository(recipes, dialect, recording().executor);

    await expect(repository.aggregate({ select: {} })).rejects.toThrow(
      'aggregate() needs something to select.',
    );
    await expect(
      repository.aggregate({
        groupBy: ['name'],
        select: { name: count() },
      }),
    ).rejects.toThrow('aggregate() selects name twice.');
    await expect(
      repository.aggregate({
        select: { total: count() },
        orderBy: { name: 'asc' } as never,
      }),
    ).rejects.toThrow('can only sort by what it selects');
  });

  it('adds to numeric columns in the database, setting onUpdate columns too', async () => {
    const counters = table('counters', {
      id: id(),
      views: integer(),
      label: text(),
      touchedAt: timestamp().onUpdate(() => new Date(5)),
    });
    const { executor, queries } = recording();
    const repository = new Repository(counters, dialect, executor);

    await repository.increment({ id: 1 }, { views: -2 });

    expect(queries[0]).toEqual(
      new Fragment(
        'update "counters" set "views" = "views" + ?, "touched_at" = ? where "id" = ? returning "id", "views", "label", "touched_at"',
        [-2, new Date(5), 1],
      ),
    );
    await expect(repository.increment({}, { views: 1 })).rejects.toThrow(
      'increment() needs a where',
    );
    await expect(repository.increment({ id: 1 }, {})).rejects.toThrow(
      'increment() needs at least one column',
    );
    await expect(
      repository.increment({ id: 1 }, { views: Number.NaN }),
    ).rejects.toThrow('increment() needs a number for views.');
    // @ts-expect-error -- label is not numeric.
    await repository.increment({ id: 1 }, { label: 1 });
  });

  it('refuses defaultSql() where the database cannot compute the value', () => {
    expect(() => id().defaultSql('1')).toThrow('already assigns an id()');
    expect(() => encrypted().defaultSql("'secret'")).toThrow(
      'An encrypted column takes defaultFn(), not defaultSql()',
    );
  });

  it("sets updatedAt() and deletedAt() to the database's time", async () => {
    const posts = table('posts', {
      id: id(),
      body: text(),
      updatedAt: updatedAt(),
      deletedAt: deletedAt(),
    });
    const { executor, queries } = recording();
    const repository = new Repository(posts, dialect, executor);

    await repository.update({ id: 1 }, { body: 'x' });
    await repository.delete({ id: 1 });
    await repository.update({ id: 1 }, { updatedAt: new Date(5) });

    expect(queries.map(({ text, values }) => [text, values])).toEqual([
      [
        expect.stringContaining('set "body" = ?, "updated_at" = clock() where'),
        ['x', 1],
      ],
      [
        expect.stringContaining(
          'set "deleted_at" = clock(), "updated_at" = clock() where',
        ),
        [1],
      ],
      [expect.stringContaining('set "updated_at" = ? where'), [new Date(5), 1]],
    ]);
    expect(() => text().onUpdateNow()).toThrow(
      'onUpdateNow() is for timestamp columns.',
    );
  });

  it('writes locks, and refuses ones it does not know', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(users, dialect, executor);

    await repository.find({ select: ['id'], limit: 1, forUpdate: true });
    await repository.find({ select: ['id'], forUpdate: 'skip locked' });
    await repository.find({ select: ['id'], forUpdate: 'nowait' });

    expect(queries.map((query) => query.text)).toEqual([
      'select "id" from "users" limit ? offset ? for update',
      'select "id" from "users" for update skip locked',
      'select "id" from "users" for update nowait',
    ]);
    await expect(
      repository.find({ forUpdate: '; drop table users' as never }),
    ).rejects.toThrow('forUpdate must be');
  });

  it('refuses relations and options that are not declared', async () => {
    const { executor } = recording(() => [{ id: 1, author_id: 'u1' }]);
    const repository = new Repository(recipes, dialect, executor);

    await expect(
      repository.find({ with: { steps: { with: { recipe: true } } } as never }),
    ).rejects.toThrow('steps has no relation recipe');
    await expect(
      repository.find({ with: { author: { where: {} } } as never }),
    ).rejects.toThrow('with.author cannot take where; it takes select, with.');
    await expect(
      repository.find({ with: { author: 'yes' } as never }),
    ).rejects.toThrow('with.author must be true or an object');
  });

  it('takes conditions written in sql', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.find({
      where: { authorId: 'u1', sql: sql`length("name") > ${5}` },
    });
    await repository.delete({ sql: sql`"servings" > ${10}` });

    expect(queries.map((query) => [query.text, query.values])).toEqual([
      [
        'select "id", "name", "servings", "tags", "notes", "author_id", "editor_id", "published_at", "created_at" from "recipes" where "author_id" = ? and (length("name") > ?)',
        ['u1', 5],
      ],
      ['delete from "recipes" where ("servings" > ?)', [10]],
    ]);
    expect(() => table('bad', { sql: text() })).toThrow(
      'cannot have a column keyed "sql"',
    );
  });
});

describe('relations()', () => {
  const people = table('people', { id: id(), bossId: integer().nullable() });

  it('leads around a circle, and keeps relations declared before', () => {
    const { people: related } = relations(
      { people },
      {
        people: (r) => ({
          boss: r.one('people', 'bossId'),
          reports: r.many('people', 'bossId'),
        }),
      },
    );
    const { people: again, pets } = relations(
      { people: related, pets: table('pets', { id: id(), of: integer() }) },
      { pets: (r) => ({ owner: r.one('people', 'of') }) },
    );

    const { boss, reports } = metaOf(related).relations;
    expect(boss.target).toBe(related);
    expect(reports.target).toBe(related);
    expect(again).toBe(related);
    expect(metaOf(pets).relations['owner'].target).toBe(related);
    expect(metaOf(people).relations).toEqual({});
  });

  it('names a table that it was not given', () => {
    expect(() =>
      relations(
        { people },
        { people: (r) => ({ a: r.one('x' as never, 'bossId') }) },
      ),
    ).toThrow('relations() was given no table x, only people.');
    expect(() => relations({ people }, { x: () => ({}) } as never)).toThrow(
      'relations() was given no table x, only people.',
    );
    expect(() => relations({ people: {} as AnyTable }, {})).toThrow(
      'relations() needs a table() for people.',
    );
  });
});

describe('conditions on related rows', () => {
  async function whereOf(
    where: Where<typeof recipes>,
  ): Promise<{ text: string; values: readonly unknown[] }> {
    const { executor, queries } = recording();
    await new Repository(recipes, dialect, executor).find({
      select: ['id'],
      where,
    });
    const [{ text: query, values }] = queries;
    return {
      text: query.replace('select "id" from "recipes" where ', ''),
      values,
    };
  }

  it('matches the row a relation points to', async () => {
    expect(await whereOf({ name: 'Soup', author: { role: 'admin' } })).toEqual({
      text: '"name" = ? and exists (select 1 from "users" "related_1" where "related_1"."id" = "recipes"."author_id" and "related_1"."role" = ?)',
      values: ['Soup', 'admin'],
    });
  });

  it('matches some, none or every one of many rows', async () => {
    const link =
      'exists (select 1 from "steps" "related_1" where "related_1"."recipe_id" = "recipes"."id"';

    expect(
      await whereOf({ steps: { some: { text: like('boil%') }, none: {} } }),
    ).toEqual({
      text: `${link} and "related_1"."text" like ?) and not ${link})`,
      values: ['boil%'],
    });
    expect(await whereOf({ steps: { every: { text: 'x' } } })).toEqual({
      text: `not ${link} and ("related_1"."text" = ?) is not true)`,
      values: ['x'],
    });
  });

  it('nests, and combines with and, or and not', async () => {
    const { notes } = relations(
      { notes: table('notes', { id: id(), recipeId: integer() }), recipes },
      {
        notes: (r) => ({
          recipe: r.one('recipes', 'recipeId'),
        }),
      },
    );
    const { executor, queries } = recording();

    await new Repository(notes, dialect, executor).count({
      or: [{ id: 1 }, { not: { recipe: { author: { displayName: 'Ada' } } } }],
    });

    expect(queries[0]).toEqual(
      new Fragment(
        'select count(*) as count from "notes" where ("id" = ? or not (exists (select 1 from "recipes" "related_1" where "related_1"."id" = "notes"."recipe_id" and exists (select 1 from "users" "related_2" where "related_2"."id" = "related_1"."author_id" and "related_2"."display_name" = ?))))',
        [1, 'Ada'],
      ),
    );
  });

  it('refuses what it does not know, and deletes that name no rows', async () => {
    const repository = new Repository(recipes, dialect, recording().executor);

    await expect(whereOf({ steps: { text: 'x' } as never })).rejects.toThrow(
      'where.steps takes some, none or every, not text.',
    );
    await expect(whereOf({ steps: {} })).rejects.toThrow(
      'where.steps needs some, none or every.',
    );
    await expect(repository.delete({ steps: { every: {} } })).rejects.toThrow(
      'delete() needs a where that names the rows',
    );
    await expect(repository.delete({ author: {} })).rejects.toThrow(
      'delete() needs a where that names the rows',
    );
    await expect(repository.delete({ steps: { none: {} } })).resolves.toBe(0);
  });
});

describe('distinct and having', () => {
  it('reads distinct rows', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.find({
      select: ['servings'],
      distinct: true,
      orderBy: { servings: 'asc' },
    });

    expect(queries[0]?.text).toBe(
      'select distinct "servings" from "recipes" order by "servings" asc',
    );
    await expect(
      repository.find({
        select: ['servings'],
        distinct: true,
        orderBy: { name: 'asc' },
      }),
    ).rejects.toThrow('sorted by columns in select, not name');
    await expect(
      repository.find({ distinct: true, with: { author: true } }),
    ).rejects.toThrow('cannot be combined');
  });

  it('keeps the groups that match having', async () => {
    const { executor, queries } = recording();
    const repository = new Repository(recipes, dialect, executor);

    await repository.aggregate({
      groupBy: ['authorId'],
      select: { cooks: countDistinct('editorId'), total: sum('servings') },
      having: { cooks: gt(1), total: between(2, 9), authorId: ne('u1') },
    });

    expect(queries[0]).toEqual(
      new Fragment(
        'select "author_id" as "authorId", count(distinct "editor_id") as "cooks", sum("servings") as "total" from "recipes" group by "author_id" having count(distinct "editor_id") > ? and sum("servings") between ? and ? and "author_id" <> ?',
        [1, 2, 9, 'u1'],
      ),
    );
    await expect(
      repository.aggregate({
        select: { total: count() },
        having: { name: 'x' } as never,
      }),
    ).rejects.toThrow('can only filter groups by what it selects, not name');
  });
});
