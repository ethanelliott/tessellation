import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Migration } from './codemod/codemod.js';
import { sourceFiles, type Tree } from './codemod/tree.js';
import { integrationImports } from './v3/integration-imports.js';
import { jobSchedules } from './v3/job-schedules.js';
import { optionalPrincipal } from './v3/optional-principal.js';
import { replyHelpers } from './v3/reply-helpers.js';
import { websocketConnection } from './v3/websocket-connection.js';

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
