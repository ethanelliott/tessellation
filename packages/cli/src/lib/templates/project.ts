export const TSCONFIG = `{
  "compilerOptions": {
    "target": "esnext",
    "module": "nodenext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "migrations"]
}
`;

export const GITIGNORE = `node_modules/
coverage/
data/
.env
`;

export const MAIN = `import { bootstrapApplication } from '@tessellation/core';

import { appProviders } from './app.ts';

await bootstrapApplication({ providers: appProviders() });
`;

export const APPLICATION_YAML = `application:
  name: __NAME__

health:
  port: \${env:HEALTH_PORT:-8081}

http:
  port: \${env:PORT:-3000}
  docs:
    title: __NAME__
__DATABASE_CONFIG__`;

export const SQLITE_CONFIG = `
sqlite:
  path: \${env:DATA_DIR:-data}/__NAME__.db
  migrations: migrations
`;

export const POSTGRES_CONFIG = `
postgres:
  url: \${env:DATABASE_URL:-postgres://postgres:postgres@localhost:5432/postgres}
  migrations: migrations
`;

export const ORACLE_CONFIG = `
oracle:
  url: \${env:DATABASE_URL:-oracle://app:app@localhost:1521/FREEPDB1}
  migrations: migrations
`;

export const DEV_YAML = `logging:
  format: pretty
  level: debug

http:
  docs:
    enabled: true
  errors:
    exposeInternal: true

dashboard:
  enabled: true
`;

export const PROD_YAML = `application:
  shutdownDelay: 5s

logging:
  format: json

http:
  trustProxy: \${env:TRUST_PROXY:-0}
  docs:
    enabled: false
`;

export const README = `# __NAME__

A [Tessellation](https://github.com/ethanelliott/tessellation) application.

- \`__RUN__ dev\` runs the app with the \`dev\` profile and restarts it on changes.
- \`__RUN__ test\` runs the tests.
- \`__RUN__ typecheck\` type-checks the project.
- \`__RUN__ start\` runs the app. Set \`TESSELLATION_PROFILES=prod\` in production.
- \`__EXEC__ tessellation doctor\` looks for mistakes before that.

The API listens on http://localhost:3000/api. Health probes and metrics are on
port 8081. Set \`PORT\` and \`HEALTH_PORT\` to change them.

With \`__RUN__ dev\` there are also:

- http://localhost:3000/docs: Swagger UI, to browse the routes and try them.
- http://localhost:3000/dashboard: each request with its queries and logs, and
  the jobs, routes, configuration, health and a profiler.

Configuration is in \`config/\`: \`application.yaml\`, with
\`application-dev.yaml\` and \`application-prod.yaml\` merged over it for those
profiles.
__DATABASE_README__`;

export const ORACLE_README = `
It builds the migrations in a schema of their own to compare them with the
tables. Make a user for that, with nothing in its schema, and set
\`ORACLE_SCRATCH_URL\` to it, such as
\`oracle://scratch:scratch@localhost:1521/FREEPDB1\`.
`;

export const DATABASE_README = `
## Database

The application applies pending migrations from \`migrations/\` when it
starts. After changing the tables in \`src/schema.ts\`, generate the next one:

\`\`\`sh
__EXEC__ tessellation-__DIALECT__ generate <name> --schema src/schema.ts
\`\`\`
__SCRATCH_README__`;
