import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Migration } from './codemod/codemod.js';
import { sourceFiles, type Tree } from './codemod/tree.js';
import { integrationImports } from './v3/integration-imports.js';
import { jobSchedules } from './v3/job-schedules.js';
import { optionalPrincipal } from './v3/optional-principal.js';
import { replyHelpers } from './v3/reply-helpers.js';
import { websocketConnection } from './v3/websocket-connection.js';
import { addUwebsockets } from './v4/add-uwebsockets.js';
import { findOneConditions } from './v4/find-one.js';
import { groupedRelations } from './v4/grouped-relations.js';
import { optionalInject } from './v4/optional-inject.js';

const PACKAGE = resolve(import.meta.dirname, '../..');

function treeOf(files: Record<string, string>): Tree {
  return {
    root: PACKAGE,
    children: (directory) => {
      const prefix = directory === '' ? '' : `${directory}/`;
      const names = Object.keys(files)
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length).split('/')[0]);
      return [...new Set(names)];
    },
    isFile: (path) => path in files,
    read: (path) => files[path] ?? null,
    write: (path, content) => {
      files[path] = content;
    },
  };
}

function migrate(migration: Migration, source: string): string {
  const files = { 'src/app.ts': source };
  migration(treeOf(files));
  return files['src/app.ts'];
}

describe('migrations.json', () => {
  const { generators } = JSON.parse(
    readFileSync(join(PACKAGE, 'migrations.json'), 'utf8'),
  ) as {
    generators: Record<string, { version: string; implementation: string }>;
  };

  it.each(Object.entries(generators))(
    'names an implementation for %s, and a version that prereleases reach',
    async (_name, { version, implementation }) => {
      const [file, symbol] = implementation.split('#');
      const module: Record<string, unknown> = await import(
        join(PACKAGE, file.replace('dist', 'src').replace(/\.js$/, '.ts'))
      );
      expect(module[symbol]).toBeTypeOf('function');
      expect(version).toMatch(/^\d+\.\d+\.\d+-0$/);
    },
  );
});

describe('sourceFiles', () => {
  it('finds the TypeScript that people write', () => {
    const files = {
      'main.ts': '',
      'apps/web/src/page.tsx': '',
      'apps/web/src/types.d.ts': '',
      'apps/web/dist/main.ts': '',
      'node_modules/other/index.ts': '',
      '.nx/cache/main.ts': '',
      'tools/run.mts': '',
      'README.md': '',
    };
    expect(sourceFiles(treeOf(files))).toEqual([
      'main.ts',
      'apps/web/src/page.tsx',
      'tools/run.mts',
    ]);
  });
});

describe('integrationImports', () => {
  it('moves only what moved', () => {
    expect(
      migrate(
        integrationImports,
        `import { inject, formatJson, Logger, randomHex as hex } from '@tessellation/core';\n\nhex(formatJson);\n`,
      ),
    ).toBe(
      `import { inject, Logger } from '@tessellation/core';\nimport { formatJson, randomHex as hex } from '@tessellation/core/integration';\n\nhex(formatJson);\n`,
    );
  });

  it('replaces an import that moved as a whole, in the style of the file', () => {
    expect(
      migrate(
        integrationImports,
        `// Logs\nimport type {\n  HealthServerRoute,\n} from "@tessellation/core"\n`,
      ),
    ).toBe(
      `// Logs\nimport type { HealthServerRoute } from "@tessellation/core/integration"\n`,
    );
  });

  it('adds to an import that is there', () => {
    expect(
      migrate(
        integrationImports,
        `import { REDACTED } from '@tessellation/core';\nimport { Batcher } from '@tessellation/core/integration';\n`,
      ),
    ).toBe(
      `import { Batcher, REDACTED } from '@tessellation/core/integration';\n`,
    );
  });

  it('leaves the same names of other modules', () => {
    const source = `import { formatJson } from './format.js';\nimport { inject } from '@tessellation/core';\n`;
    expect(migrate(integrationImports, source)).toBe(source);
  });
});

describe('jobSchedules', () => {
  it('tells cron expressions from durations', () => {
    expect(
      migrate(
        jobSchedules,
        `import { provideJob } from '@tessellation/core';
provideJob({ name: 'a', schedule: '0 3 * * *', run });
provideJob({ name: 'b', schedule: '30s', run });
provideJob({ name: 'c', schedule: { every: '1m' }, run });
provideJob({ name: 'd', schedule, run });
other({ schedule: '30s' });
`,
      ),
    ).toBe(
      `import { provideJob } from '@tessellation/core';
provideJob({ name: 'a', schedule: { cron: '0 3 * * *' }, run });
provideJob({ name: 'b', schedule: { every: '30s' }, run });
provideJob({ name: 'c', schedule: { every: '1m' }, run });
provideJob({ name: 'd', schedule, run });
other({ schedule: '30s' });
`,
    );
  });
});

describe('optionalPrincipal', () => {
  it('keeps the meaning of both functions', () => {
    expect(
      migrate(
        optionalPrincipal,
        `import { principal, requirePrincipal, routes } from '@tessellation/http';
const a = () => principal()?.id;
const b = () => requirePrincipal().id;
`,
      ),
    ).toBe(
      `import { principal, routes } from '@tessellation/http';
const a = () => principal({ optional: true })?.id;
const b = () => principal().id;
`,
    );
  });

  it('does not let a variable hide the new name', () => {
    expect(
      migrate(
        optionalPrincipal,
        `import { requirePrincipal } from '@tessellation/http';
const handler = () => {
  const principal = requirePrincipal();
  return principal.id;
};
`,
      ),
    ).toBe(
      `import { principal as requirePrincipal } from '@tessellation/http';
const handler = () => {
  const principal = requirePrincipal();
  return principal.id;
};
`,
    );
  });

  it('keeps names that the file gives to others', () => {
    expect(
      migrate(
        optionalPrincipal,
        `import { requirePrincipal } from '@tessellation/http';\nexport const auth = { requirePrincipal };\n`,
      ),
    ).toBe(
      `import { principal as requirePrincipal } from '@tessellation/http';\nexport const auth = { requirePrincipal };\n`,
    );
  });

  it('follows an alias, and leaves a parameter with the same name', () => {
    expect(
      migrate(
        optionalPrincipal,
        `import { principal, requirePrincipal as who } from '@tessellation/http';
const a = (principal: () => string) => principal();
const b = () => [principal(), who()];
`,
      ),
    ).toBe(
      `import { principal, principal as who } from '@tessellation/http';
const a = (principal: () => string) => principal();
const b = () => [principal({ optional: true }), who()];
`,
    );
  });
});

describe('replyHelpers', () => {
  it('writes the status', () => {
    expect(
      migrate(
        replyHelpers,
        `import { accepted, ok, redirect } from '@tessellation/http';
const a = () => ok({ id: 1 }).header('x-a', 'b');
const b = () => accepted(job);
const c = () => redirect('/login');
const d = () => redirect('/login', 303);
`,
      ),
    ).toBe(
      `import { reply, redirect } from '@tessellation/http';
const a = () => reply(200, { id: 1 }).header('x-a', 'b');
const b = () => reply(202, job);
const c = () => redirect('/login', 302);
const d = () => redirect('/login', 303);
`,
    );
  });

  it('leaves a helper that is passed on to the compiler', () => {
    const source = `import { ok } from '@tessellation/http';\nconst a = () => load().then(ok);\nconst b = () => ok(1);\n`;
    expect(migrate(replyHelpers, source)).toBe(source);
  });
});

describe('websocketConnection', () => {
  it('renames the type, and not the global of the same name elsewhere', () => {
    const files = {
      'live.ts': `import { type WebSocket } from '@tessellation/http';\nconst send = (socket: WebSocket<string>) => socket;\n`,
      'client.ts': `import { routes } from '@tessellation/http';\nconst socket: WebSocket = new WebSocket('ws://localhost');\n`,
    };
    const before = files['client.ts'];
    websocketConnection(treeOf(files));
    expect(files).toEqual({
      'live.ts': `import { type WebSocketConnection } from '@tessellation/http';\nconst send = (socket: WebSocketConnection<string>) => socket;\n`,
      'client.ts': before,
    });
  });
});

describe('findOneConditions', () => {
  const migrated = (code: string): string =>
    migrate(
      findOneConditions,
      `import { Database } from '@tessellation/sqlite';\n${code}`,
    ).replace(/^.*\n/, '');

  it.each([
    [
      `db.from(notes).findOne({ where: { id } });`,
      `db.from(notes).findOne({ id });`,
    ],
    [`db.from(notes).findOne({ where });`, `db.from(notes).findOne(where);`],
    [
      `db.from(notes).findOne({ where: { id }, with: { author: true } });`,
      `db.from(notes).findOne({ id }, { with: { author: true } });`,
    ],
    [
      `db.from(notes).findOne({ orderBy: { id: 'asc' }, where: { id } });`,
      `db.from(notes).findOne({ id }, { orderBy: { id: 'asc' } });`,
    ],
    [
      `db.from(notes).findOne({ orderBy: { id: 'desc' } });`,
      `db.from(notes).findOne({}, { orderBy: { id: 'desc' } });`,
    ],
    [
      `db.from(notes).withDeleted().findOne({ where: { id } });`,
      `db.from(notes).withDeleted().findOne({ id });`,
    ],
    [
      `db.from(a).findOne({ where: { id: (await db.from(b).findOne({ where: { x } }))?.id }, select: ['id'] });`,
      `db.from(a).findOne({ id: (await db.from(b).findOne({ x }))?.id }, { select: ['id'] });`,
    ],
  ])('rewrites %s', (before, after) => {
    expect(migrated(before)).toBe(after);
  });

  it('keeps the comments and lines of the other options', () => {
    expect(
      migrated(`await this.db.from(parties).findOne({
  where: { id },
  // Two people answering at once: one after the other.
  forUpdate: true,
});
`),
    ).toBe(`await this.db.from(parties).findOne({ id }, {
  // Two people answering at once: one after the other.
  forUpdate: true,
});
`);
  });

  it('follows a repository that is kept or passed', () => {
    expect(
      migrated(`import type { Repository } from '@tessellation/orm';
const all = db.from(notes);
all.findOne({ where: { id } });
class Notes {
  private readonly notes = inject(Database).from(notes);
  get = (id: number) => this.notes.findOne({ where: { id } });
}
const first = (rows: Repository<typeof notes>) => rows.findOne({ where: { id: 1 } });
`),
    ).toBe(`import type { Repository } from '@tessellation/orm';
const all = db.from(notes);
all.findOne({ id });
class Notes {
  private readonly notes = inject(Database).from(notes);
  get = (id: number) => this.notes.findOne({ id });
}
const first = (rows: Repository<typeof notes>) => rows.findOne({ id: 1 });
`);
  });

  it('takes the conditions out of options that are nothing else', () => {
    expect(
      migrated(`const mine = { where: { ownerId } };
const only = { where: { id } } as const;
const all = await db.from(accounts).find(mine);
const one = await db.from(snapshots).findOne(mine);
const two = await db.from(snapshots).findOne(only);
`),
    ).toBe(`const mine = { where: { ownerId } };
const only = { where: { id } } as const;
const all = await db.from(accounts).find(mine);
const one = await db.from(snapshots).findOne(mine.where);
const two = await db.from(snapshots).findOne(only.where);
`);
  });

  it.each([
    `const mine = { where: { id }, with: { a: true } };\ndb.from(notes).findOne(mine);`,
    `let mine = { where: { id } };\ndb.from(notes).findOne(mine);`,
    `const mine: Options = { where: { id } };\ndb.from(notes).findOne(mine);`,
    `const mine = { id };\ndb.from(notes).findOne(mine);`,
    `const first = (mine: Options) => db.from(notes).findOne(mine);`,
    `repository.findOne({ where: { id } });`,
    `import { Repository } from 'typeorm';\nconst get = (users: Repository<User>) => users.findOne({ where: { id } });`,
    `class Users {\n  @InjectRepository(User) private users: Repository<User>;\n  get = () => this.users.findOne({ where: { id } });\n}`,
    `db.from('notes').findOne({ where: { id } });`,
    `db.from(notes).findOne();`,
    `db.from(notes).findOne({ id });`,
    `db.from(notes).findOne({ id }, { with: { author: true } });`,
    `db.from(notes).findOne(options);`,
    `db.from(notes).findOne({ ...options, where: { id } });`,
    `db.from(notes).findOne({ /* the key */ where: { id } });`,
    `db.from(notes).findOne({\n  where: { id }, // the key\n});`,
  ])('leaves %s', (source) => {
    expect(migrated(source)).toBe(source);
  });
});

describe('groupedRelations', () => {
  it('declares the tables of a file together, with their comments', () => {
    expect(
      migrate(
        groupedRelations,
        `import { id, integer, relations, table } from '@tessellation/orm';
import { tags } from './tags.js';

// The tables of the blog.

const postTable = table('posts', { id: id(), authorId: integer() });

/** Who writes. */
export const users = relations(table('users', { id: id() }), (r) => ({
  // The newest last.
  posts: r.many(postTable, 'authorId', { orderBy: { id: 'asc' } }),
}));

const postTags = table('post_tags', { postId: integer(), tagId: integer() });

/** What they write. */
export const posts = relations(postTable, (r) => ({
  author: r.one(users, 'authorId'),
  parent: r.one(postTable, 'parentId'),
  tags: r.manyToMany(tags, postTags, { from: 'postId', to: 'tagId' }),
}));

export type Post = Row<typeof posts>;
`,
      ),
    ).toBe(`import { id, integer, relations, table } from '@tessellation/orm';
import { tags } from './tags.js';

// The tables of the blog.

const postTable = table('posts', { id: id(), authorId: integer() });

const postTags = table('post_tags', { postId: integer(), tagId: integer() });

export const { users, posts } = relations(
  {
    /** Who writes. */
    users: table('users', { id: id() }),
    /** What they write. */
    posts: postTable,
    tags,
    postTags,
  },
  {
    users: (r) => ({
  // The newest last.
  posts: r.many('posts', 'authorId', { orderBy: { id: 'asc' } }),
}),
    posts: (r) => ({
  author: r.one('users', 'authorId'),
  parent: r.one('posts', 'parentId'),
  tags: r.manyToMany('tags', 'postTags', { from: 'postId', to: 'tagId' }),
}),
  },
);

export type Post = Row<typeof posts>;
`);
  });

  it('exports only what was exported, and keeps the scopes apart', () => {
    expect(
      migrate(
        groupedRelations,
        `import { relations as relate } from "@tessellation/orm";
export const a = relate(aTable, (r) => ({ b: r.one(bTable, "bId") }));
const b = relate(bTable, (r) => ({ as: r.many(aTable, "bId") }));
it("works", () => {
  const c = relate(cTable, (r) => ({ a: r.one(a, "aId") }));
});
`,
      ),
    ).toBe(`import { relations as relate } from "@tessellation/orm";
const { a, b } = relate(
  {
    a: aTable,
    b: bTable,
  },
  {
    a: (r) => ({ b: r.one("b", "bId") }),
    b: (r) => ({ as: r.many("a", "bId") }),
  },
);
export { a };
it("works", () => {
  const { c } = relate(
  {
    c: cTable,
    a,
  },
  {
    c: (r) => ({ a: r.one("a", "aId") }),
  },
);
});
`);
  });

  it.each([
    [
      'one of them is a mystery',
      `const a = relations(aTable, (r) => ({ b: r.one(bTable, 'bId') }));\nconst b = relations(bTable, (r) => ({ a: r.many(choose(), 'bId') }));`,
    ],
    [
      'the builder goes elsewhere',
      `const a = relations(aTable, (r) => shared(r));`,
    ],
    [
      'a table has relations twice',
      `const a = relations(t, (r) => ({ b: r.one(b, 'bId') }));\nconst c = relations(t, (r) => ({ d: r.one(d, 'dId') }));`,
    ],
    [
      'a table is used before the last of them',
      `const a = relations(aTable, (r) => ({ b: r.one(bTable, 'bId') }));\nregister(a);\nconst b = relations(bTable, (r) => ({ a: r.many(aTable, 'bId') }));`,
    ],
    [
      'it is not kept in a variable',
      `register(relations(aTable, (r) => ({ b: r.one(bTable, 'bId') })));`,
    ],
    [
      'they are declared together already',
      `const { a, b } = relations({ a: aTable, b: bTable }, { a: (r) => ({ b: r.one('b', 'bId') }) });`,
    ],
  ])('leaves them when %s', (_, code) => {
    const source = `import { relations } from '@tessellation/orm';\n${code}\n`;
    expect(migrate(groupedRelations, source)).toBe(source);
  });
});

describe('optionalInject', () => {
  const migrated = (code: string): string =>
    migrate(
      optionalInject,
      `import { inject } from '@tessellation/core';\n${code}`,
    ).replace(/^.*\n/, '');
  const call = 'inject(Cache, { optional: true })';

  it.each([
    [
      `const cache = ${call};\nif (cache === null) stop();`,
      `const cache = ${call} ?? null;\nif (cache === null) stop();`,
    ],
    [`export const cache = ${call};`, `export const cache = ${call} ?? null;`],
    [`const load = () => ${call};`, `const load = () => ${call} ?? null;`],
    [
      `const known = ${call} !== null;`,
      `const known = (${call} ?? null) !== null;`,
    ],
    [`return_({ cache: ${call} });`, `return_({ cache: ${call} ?? null });`],
    [
      `const cache = ${call};\nsend({ cache });`,
      `const cache = ${call} ?? null;\nsend({ cache });`,
    ],
    [
      `const cache = app.get(Cache, { optional: true });\nexpect(cache).toBeNull();`,
      `const cache = app.get(Cache, { optional: true }) ?? null;\nexpect(cache).toBeNull();`,
    ],
    [
      `class A {\n  private readonly cache = ${call};\n  has = () => this.cache !== null;\n}`,
      `class A {\n  private readonly cache = ${call} ?? null;\n  has = () => this.cache !== null;\n}`,
    ],
    [
      `class A {\n  readonly cache = ${call};\n}`,
      `class A {\n  readonly cache = ${call} ?? null;\n}`,
    ],
  ])('keeps null in %s', (before, after) => {
    expect(migrated(before)).toBe(after);
  });

  it.each([
    `const all = ${call} ?? [];`,
    `const size = ${call}?.size;`,
    `if (!${call}) stop();`,
    `const cache = ${call};\ncache?.clear();\nif (cache != null) go();\nif (cache && ready) go();`,
    `class A {\n  private readonly cache = ${call};\n  #store = ${call};\n  clear = () => this.cache?.clear() ?? this.#store?.clear();\n}`,
    `const cache = inject(Cache);\nif (cache === null) stop();`,
    `const cache = inject(Cache, { optional: false });\nif (cache === null) stop();`,
    `const cache = map.get(Cache);\nif (cache === null) stop();`,
  ])('leaves %s', (source) => {
    expect(migrated(source)).toBe(source);
  });
});

describe('running the migrations to 4.0 again', () => {
  it('changes nothing', () => {
    const once = [findOneConditions, groupedRelations, optionalInject].map(
      (migration) => (source: string) => migrate(migration, source),
    );
    const source = `import { inject } from '@tessellation/core';
import { relations } from '@tessellation/orm';
export const a = relations(aTable, (r) => ({ b: r.one(b, 'bId') }));
const cache = inject(Cache, { optional: true });
db.from(a).findOne({ where: { id: cache }, orderBy: { id: 'asc' } });
`;
    const all = (text: string): string =>
      once.reduce((result, change) => change(result), text);

    expect(all(source)).not.toBe(source);
    expect(all(all(source))).toBe(all(source));
  });
});

describe('addUwebsockets', () => {
  const { devDependencies } = JSON.parse(
    readFileSync(resolve(PACKAGE, '../http/package.json'), 'utf8'),
  ) as { devDependencies: Record<string, string> };
  const tested = devDependencies['uWebSockets.js'];
  const manifest = (content: object, indent: number | string = 2): string =>
    `${JSON.stringify(content, null, indent)}\n`;
  const app = {
    name: 'app',
    dependencies: { '@tessellation/http': '^4.0.0', zod: '^4.0.0' },
    scripts: { start: 'node src/main.ts' },
  };
  const migrated = {
    ...app,
    dependencies: {
      '@tessellation/http': '^4.0.0',
      'uWebSockets.js': tested,
      zod: '^4.0.0',
    },
  };

  it('adds the tested version beside the HTTP package, in the style of the file', () => {
    const files = {
      'package.json': manifest({
        devDependencies: { '@tessellation/http': '^4.0.0' },
      }),
      'apps/api/package.json': manifest(app, '\t'),
      'apps/web/package.json': manifest({ dependencies: { vue: '^3.0.0' } }),
    };
    const web = files['apps/web/package.json'];

    expect(addUwebsockets(treeOf(files))).toEqual([
      expect.stringContaining('added to package.json, apps/api/package.json,'),
    ]);
    expect(files).toEqual({
      'package.json': manifest({
        devDependencies: {
          '@tessellation/http': '^4.0.0',
          'uWebSockets.js': tested,
        },
      }),
      'apps/api/package.json': manifest(migrated, '\t'),
      'apps/web/package.json': web,
    });
  });

  it.each([
    ['has it already', migrated],
    [
      'only needs the HTTP package from others',
      { peerDependencies: { '@tessellation/http': '^4.0.0' } },
    ],
  ])('leaves a package that %s, also when it runs twice', (_label, content) => {
    const files = { 'package.json': manifest(content) };
    expect(addUwebsockets(treeOf(files))).toEqual([]);
    expect(files).toEqual({ 'package.json': manifest(content) });
  });

  it('leaves what it cannot read', () => {
    const files = {
      'package.json': '{ "@tessellation/http": <%= version %> }',
    };
    const before = { ...files };
    expect(addUwebsockets(treeOf(files))).toEqual([]);
    expect(files).toEqual(before);
  });

  it.each<[string, Record<string, string>]>([
    [
      'package.json',
      {
        'package.json': manifest({
          ...app,
          overrides: { 'uWebSockets.js': 'file:./none' },
        }),
      },
    ],
    [
      'pnpm-workspace.yaml',
      {
        'package.json': manifest(app),
        'pnpm-workspace.yaml': "overrides:\n  uWebSockets.js: '-'\n",
      },
    ],
  ])('leaves it to people where %s overrides it', (path, files) => {
    const before = { ...files };
    expect(addUwebsockets(treeOf(files))).toEqual([
      expect.stringMatching(`^${path} overrides uWebSockets.js`),
    ]);
    expect(files).toEqual(before);
  });
});
