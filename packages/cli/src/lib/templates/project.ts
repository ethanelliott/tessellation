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
  port: \${env:PORT:-3000}__PUBLIC_URL__
  docs:
    title: __NAME__
__DATABASE_CONFIG____ACCOUNTS_CONFIG__`;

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

export const PUBLIC_URL = `
  publicUrl: \${env:PUBLIC_URL:-http://localhost:3000}`;

export const ACCOUNTS_CONFIG = `
encryption:
  keys:
    - \${env:ENCRYPTION_KEY}

mail:
  from: \${env:MAIL_FROM:-hello@example.com}
`;

export const ACCOUNTS_DEV = `
mail:
  transport: log
`;

export const ACCOUNTS_PROD = `
mail:
  from: \${env:MAIL_FROM}
  url: \${env:MAIL_URL}
`;

export const ACCOUNTS_ENV_EXAMPLE = `# The key that encrypts what is secret, from: openssl rand -base64 32
ENCRYPTION_KEY=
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
__DATABASE_README____ACCOUNTS_README____ADMIN_README____JOBS_README__
## Production

\`Dockerfile\` makes an image that runs the application with the \`prod\` profile:

\`\`\`sh
docker build -t __IMAGE__ .
docker run -p 3000:3000__DOCKER_OPTIONS__ __IMAGE__
\`\`\`

__SERVER_ENV__The image needs the lockfile that \`__INSTALL__\` writes, so commit that too.
\`.github/workflows/ci.yml\` type-checks and tests the application, looks for
mistakes with \`tessellation doctor\`, and builds the image, on GitHub.
__PNPM_README__`;

export const ACCOUNTS_README = `
## Accounts

People sign up, sign in and reset their password at http://localhost:3000. The
pages are in \`src/account-pages.ts\` and \`assets/\`, and call the routes under
\`/api/account\`. Each user has notes of their own.

With \`__RUN__ dev\` mails are written to the log instead of sent: open the link
you find there. \`.env\` holds the key that encrypts two-factor codes and
links. Git ignores it, so give production a key of its own.

Sessions are kept in memory, and end when the application restarts. Add
\`provideRedis()\` from \`@tessellation/redis\` to keep them, and to run several
instances.
`;

export const ADMIN_README = `
## Admin site

http://localhost:3000/admin shows and changes the rows of the tables in
\`src/admin.ts\`, for users with the role \`admin\`. Sign up, give yourself the
role, and sign in again:

\`\`\`sh
__EXEC__ tessellation run make-admin you@example.com
\`\`\`
`;

export const JOBS_README = `
## Jobs

\`src/jobs.ts\` has a queue for each kind of work to do in the background, and a
job that runs every morning. The database keeps the queues, so work survives a
restart, and is tried again when it fails.
`;

export const PNPM_README = `
\`pnpm-workspace.yaml\` lets pnpm install uWebSockets.js, the server of
\`@tessellation/http\`, which comes from GitHub and not from npm.
`;

export const POSTGRES_README = `
It builds the migrations in a schema that it drops again, to compare them with
the tables. Add \`--url\` with a database for that, such as the one you develop
with, or install \`@electric-sql/pglite\` and \`@electric-sql/pglite-socket\` to
need none.
`;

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
