const INTRO = '';

export interface PageSource {
  readonly path: string;
  readonly title: string;
  readonly file: string;
  readonly sections: readonly string[] | undefined;
}

interface PageGroup {
  readonly title: string;
  readonly pages: readonly PageSource[];
}

type Place = readonly [path: string, title: string, ...sections: string[]];

function whole(path: string, title: string, file: string): PageSource {
  return { path, title, file, sections: undefined };
}

function parts(file: string, places: readonly Place[]): PageSource[] {
  return places.map(([path, title, ...sections]) => ({
    path,
    title,
    file,
    sections: sections.length === 0 ? [title] : sections,
  }));
}

const CORE = 'packages/core/README.md';
const HTTP = 'packages/http/README.md';
const ORM = 'packages/orm/README.md';

export const CONTENTS: readonly PageGroup[] = [
  {
    title: 'Introduction',
    pages: [
      whole('introduction', 'What is Tessellation?', 'docs/introduction.md'),
      whole('getting-started', 'Getting started', 'docs/getting-started.md'),
      whole('cookbook', 'Cookbook', 'docs/cookbook.md'),
      whole('design', 'Design principles', 'docs/design.md'),
      whole(
        'existing-database',
        'Adopting an existing database',
        'docs/existing-database.md',
      ),
      whole(
        'upgrading-to-4',
        'Upgrading from 3 to 4',
        'docs/upgrading-to-4.md',
      ),
      whole(
        'upgrading-to-3',
        'Upgrading from 2.4 to 3.0',
        'docs/upgrading-to-3.md',
      ),
    ],
  },
  {
    title: 'Application',
    pages: parts(CORE, [
      ['core/', '@tessellation/core', INTRO],
      ['core/dependency-injection', 'Dependency injection'],
      ['core/configuration', 'Configuration'],
      ['core/lifecycle', 'Lifecycle'],
      ['core/commands', 'Commands'],
      ['core/testing', 'Testing'],
      ['core/http-clients', 'HTTP clients'],
      ['core/retries-and-limits', 'Retries, limits and batches'],
      ['core/interrupting-work', 'Interrupting work'],
      ['core/feature-flags', 'Feature flags'],
      ['core/translations', 'Translations'],
      ['core/tenants', 'Tenants'],
      ['core/async-context', 'Async context'],
      ['core/audit-log', 'Audit log'],
      ['core/encryption', 'Encryption and tokens'],
      ['core/threads', 'Work on other threads'],
      ['core/csv', 'CSV'],
      ['core/building-on-core', 'Building on core'],
    ]),
  },
  {
    title: 'HTTP',
    pages: parts(HTTP, [
      ['http/', '@tessellation/http', INTRO],
      ['http/routes', 'Routes'],
      ['http/errors', 'Errors'],
      ['http/middleware', 'Middleware', 'Middleware', 'Tracing'],
      ['http/request-scope', 'Request-scoped providers'],
      ['http/uploads', 'Forms and uploads'],
      ['http/files', 'Files and static assets'],
      ['http/html', 'Server-rendered HTML'],
      ['http/vite', 'Web apps with Vite'],
      ['http/client', 'Typed client'],
      [
        'http/openapi',
        'OpenAPI and Swagger UI',
        'OpenAPI and Swagger UI',
        'Tools for language models',
      ],
      ['http/versions', 'API versions'],
      ['http/caching', 'Response caching'],
      ['http/idempotency', 'Idempotency keys'],
      ['http/webhooks', 'Webhooks'],
      ['http/languages', 'Languages'],
      [
        'http/tenants-and-flags',
        'Tenants and flags',
        'Tenants',
        'Feature flags',
      ],
      ['http/dashboard', 'Development dashboard'],
      ['http/testing', 'Testing'],
      [
        'http/configuration',
        'Configuration and proxies',
        'Configuration',
        'Reverse proxy',
      ],
    ]),
  },
  {
    title: 'Sign-in and security',
    pages: [
      ...parts(HTTP, [
        ['http/authentication', 'Authentication'],
        ['http/cookies', 'Cookies'],
        ['http/csrf', 'Cross-site request forgery'],
        ['http/signed-urls', 'Signed URLs'],
        ['http/rate-limiting', 'Rate limiting'],
        ['http/load-shedding', 'Load shedding'],
      ]),
      whole('accounts', 'User accounts', 'packages/accounts/README.md'),
      whole('security', 'Security guide', 'docs/security.md'),
    ],
  },
  {
    title: 'Database',
    pages: [
      ...parts(ORM, [
        ['orm/', '@tessellation/orm', INTRO, 'Database packages'],
        ['orm/tables', 'Tables'],
        ['orm/relations', 'Relations and foreign keys'],
        ['orm/queries', 'Queries'],
        ['orm/schemas', 'Schemas for routes'],
        ['orm/views', 'Views'],
        ['orm/migrations', 'Migrations'],
        ['orm/constraints', 'Broken constraints'],
        ['orm/type-checking', 'Type checking'],
        ['orm/audit-log', 'Audit log'],
        ['orm/factories', 'Factories and seed data'],
      ]),
      whole('postgres', 'PostgreSQL', 'packages/postgres/README.md'),
      whole('sqlite', 'SQLite', 'packages/sqlite/README.md'),
      whole('oracle', 'Oracle Database', 'packages/oracle/README.md'),
    ],
  },
  {
    title: 'Jobs and real time',
    pages: [
      ...parts(CORE, [
        ['core/job-queues', 'Job queues'],
        ['core/scheduled-jobs', 'Scheduled jobs'],
        ['core/connections', 'Connections that drop'],
        ['core/topics', 'Topics'],
        ['core/caching', 'Caching'],
        ['core/locks', 'Locks'],
      ]),
      ...parts(HTTP, [
        ['http/websockets', 'WebSockets'],
        ['http/streaming', 'Streaming and server-sent events'],
        ['http/push-notifications', 'Push notifications'],
      ]),
      whole('redis', 'Redis', 'packages/redis/README.md'),
      whole('bullmq', 'BullMQ', 'packages/bullmq/README.md'),
    ],
  },
  {
    title: 'Operations',
    pages: [
      whole('deployment', 'Deployment', 'docs/deployment.md'),
      ...parts(CORE, [
        ['core/health', 'Health probes'],
        ['core/logging', 'Logging'],
        ['core/error-reporting', 'Error reporting'],
        ['core/metrics', 'Metrics'],
        ['core/tracing', 'Tracing', 'Tracing', 'OpenTelemetry export'],
        ['core/profiling', 'Profiling'],
      ]),
      whole(
        'config-reference',
        'Configuration reference',
        'docs/config-reference.md',
      ),
    ],
  },
  {
    title: 'More packages',
    pages: [
      whole('admin', 'Admin site', 'packages/admin/README.md'),
      whole('mail', 'Mail', 'packages/mail/README.md'),
      whole('storage', 'File storage', 'packages/storage/README.md'),
      whole('mcp', 'Language model tools', 'packages/mcp/README.md'),
      whole('cli', 'Command line', 'packages/cli/README.md'),
    ],
  },
];

export const PAGES: readonly PageSource[] = CONTENTS.flatMap(
  ({ pages }) => pages,
);
