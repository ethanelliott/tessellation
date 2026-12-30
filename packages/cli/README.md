# @tessellation/cli

The `tessellation` command: `new` scaffolds an application, `dev` runs it and
restarts it when its files change, `run` runs one of its commands, `db` makes and
applies migrations, `doctor` looks for mistakes before production, and `generate`
adds tables and routes. Needs Node.js 26 or later.

```sh
pnpm dlx @tessellation/cli new notes
cd notes
pnpm dev
```

## `tessellation new`

```sh
tessellation new <directory> [--database sqlite|postgres|oracle|none]
                 [--accounts] [--admin] [--jobs] [--name <name>] [--no-install]
```

Creates the application that [getting started](../../docs/getting-started.md)
builds, ready to run:

- `src/app.ts`, the application: health probes, metrics and tracing, the database,
  the routes and the HTTP server under `/api`.
- Routes with request and response schemas: notes backed by the database, or
  a hello route with `--database none`.
- `src/app.spec.ts`, tests that start the application in memory.
- `config/application.yaml`, with `application-dev.yaml` (readable logs,
  internal error causes in responses, Swagger UI at `/docs` and the
  [development dashboard](../http#development-dashboard) at `/dashboard`) and
  `application-prod.yaml` (JSON logs, neither of those pages, a shutdown delay
  for load balancers).
- For a database, the table in `src/schema.ts` and its first migration in
  `migrations/`, applied when the application starts.
- `package.json` scripts: `dev`, `start`, `test` and `typecheck`.
- `Dockerfile`, for an image of the application with the `prod` profile, and
  `.github/workflows/ci.yml`, which checks it, tests it and runs
  [`doctor`](#tessellation-doctor) on GitHub. Both use the package manager that
  ran the command. Delete them if you deploy or test another way.

Three options add more, all for the database chosen:

| Option       | Adds                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--accounts` | A table of users who sign up, sign in and reset their password, with [`@tessellation/accounts`](../accounts), and pages for that. Each user has notes of their own. In development, mails go to the log                                                      |
| `--admin`    | A site at `/admin` to see and change the tables, with [`@tessellation/admin`](../admin), for users with the role `admin`. `tessellation run make-admin <email>` gives someone that role. It turns `--accounts` on                                            |
| `--jobs`     | `src/jobs.ts`, with a [queue](../core#job-queues) that does something with each new note, and a [job](../core#scheduled-jobs) that runs every morning. With accounts, mails are sent from a queue too, so that one is tried again when the mail server fails |

```sh
tessellation new shop --database postgres --admin --jobs
```

`--database` defaults to `sqlite`, which needs nothing installed. With
`postgres` or `oracle`, the app reads `DATABASE_URL` and its tests run when
`DATABASE_URL` is set. The dependencies are installed with the package manager
that ran the command (npm, pnpm, Yarn or Bun) unless `--no-install` is given.
The directory must be missing or empty.

## `tessellation dev`

```sh
tessellation dev [<entry>] [--profile <profile>] [--typecheck] [-- <node options>]
```

Runs `src/main.ts`, or `<entry>`, with `node --watch`. It restarts the
application when a file in `src/`, `config/` or `migrations/` changes, after
stopping it gracefully, so connections close and the port is released.

- It selects the `dev` config profile, or `--profile`, unless
  `TESSELLATION_PROFILES` is set.
- It loads `.env` when there is one.
- It runs `node` with `--enable-source-maps`, so stack traces show the source of
  packages.
- `--typecheck` also runs `tsc --noEmit --watch` beside the application,
  using the project's TypeScript.
- Options after `--` go to `node`, such as `-- --inspect`.

## `tessellation run`

```sh
tessellation run [--entry <entry>] [--profile <profile>] <command> [<arguments>]
```

Runs a command that the application adds with
[`provideCommand()`](../core#commands), as `node src/main.ts run <command>` does.
It loads `.env`, selects the config profile and enables source maps like `dev`. Without a command it
lists them. `tessellation run openapi openapi.json` comes with
`@tessellation/http`.

## `tessellation db`

```sh
tessellation db generate <name> [--schema <module>]
tessellation db check [--database <database>]
tessellation db migrate
tessellation db status
tessellation db rollback [--steps <n>]
tessellation db index
```

Makes [migrations](../orm#migrations) from the tables in `src/schema.ts`, and
applies them. It finds the application's database package by itself. When there are
several, choose one with `--dialect sqlite`, `postgres` or `oracle`.

It loads `.env` and selects the `dev` config profile, or `--profile`, like `dev`
does. `tessellation db help` lists every option.

## `tessellation doctor`

```sh
tessellation doctor [<entry>] [--profile <profile>] [--connect]
```

Looks for mistakes to fix before an application goes to production. It reads
the project and loads the application without starting it, so nothing is
changed and no port is opened:

```
The application, with the profile prod:

  ✗ mail.password is a secret, and is written in config/application.yaml.
    Read it with ${file:...} or ${env:...} instead. If the file was ever shared, replace the secret too.
  ! One route changes data without asking who is calling: POST /api/notes.
    The application has no provideAuth(), so it cannot tell callers apart.

  1 problem, 1 suggestion.
```

It exits with 1 when it finds a problem (`✗`), for a step in CI. Suggestions
(`!`) may be fine for your application, and don't fail it.

| Looks at          | For                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The project       | An old Node.js, packages of different versions or a second copy of `@tessellation/core`, a `.env` in Git, no source maps                                                                       |
| The configuration | Settings that are invalid or missing, secrets written in the files, logs made for development                                                                                                  |
| The providers     | A `provide*` function that the code needs and the application doesn't list, [as far as the source shows](../core#missing-providers)                                                            |
| HTTP              | Error causes and stack traces in replies, CORS for any origin with credentials, the documentation and the dashboard, security headers, rate limits, timeouts, `trustProxy`                     |
| Sign-in           | Routes that change data without authentication, tokens without an `audience`, sessions kept in memory                                                                                          |
| Mail              | Mails that go to the log                                                                                                                                                                       |
| The databases     | With `--connect`: migrations that starting would apply, that changed after they were applied, or that this version does not have, and tables that differ from their definitions. It only reads |

- It selects the `prod` profile, unless `TESSELLATION_PROFILES` or `--profile`
  names another, and loads `.env`.
- What production sets, such as `${env:DATABASE_URL}`, is reported as a
  suggestion when it is not set here. Checks that need it are left out, so set
  a value to run them: it need not be the real one without `--connect`.
- `node src/main.ts run doctor` examines the application alone, such as in a
  container with its real configuration.
- Add checks of your own with [`provideDoctorCheck()`](../core#checks-before-production).

## `tessellation generate`

```sh
tessellation generate resource projects title:text 'due:date?' status:open,done
tessellation generate table tags name:text
tessellation generate routes reports
```

Adds code to an application with the layout `new` creates:

- `resource` adds a table, its migration, routes to list, add, get, change and
  delete rows, and a test of them.
- `table` adds only the table, to `src/schema.ts`, and its migration.
- `routes` adds a group of routes with a test, and no table.

It registers them in `src/app.ts`, and says what is left where it can't, such
as when nothing calls `provideRoutes()`. It never overwrites a file. The code
is yours to change: running the command again doesn't update it.

- **Fields** are `name:type`, and `name` alone is text. The types are `text`,
  `integer`, `number`, `decimal` (two decimal places), `boolean`, `date`,
  `timestamp` and `uuid`, or a list of values such as `open,done`. A field that
  ends with `?` may be null.
- **Names** are plural, as in `order-items`. `--singular person` sets the
  singular where dropping the ending gives the wrong one.
- **`--no-migration`** leaves the migration to you.

The new routes are public. Add [`authenticated()`](../http#authentication) to
those that shouldn't be.

## From code

`scaffold()`, `generate()`, `database()`, `dev()`, `runInApplication()` and
`runCli()` are exported for tools that build on them:

```ts
import { scaffold } from '@tessellation/cli';

scaffold({ directory: 'services/billing', database: 'postgres' });
```
