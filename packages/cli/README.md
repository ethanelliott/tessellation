# @tessellation/cli

The `tessellation` command: `new` scaffolds an application, `dev` runs it and
restarts it when its files change, and `run` runs one of its commands. Needs Node.js 26 or later.

```sh
pnpm dlx @tessellation/cli new notes
cd notes
pnpm dev
```

## `tessellation new`

```sh
tessellation new <directory> [--database sqlite|postgres|none] [--name <name>] [--no-install]
```

Creates the application that [getting started](../../docs/getting-started.md)
builds, ready to run:

- `src/app.ts`, the application's providers: a health server with metrics, the
  database, the routes and the HTTP server under `/api`.
- Routes with request and response schemas: notes backed by the database, or
  a hello route with `--database none`.
- `src/app.spec.ts`, tests that start the application in memory.
- `config/application.yaml`, with `application-dev.yaml` (readable logs,
  internal error causes in responses) and `application-prod.yaml` (JSON logs,
  no Swagger UI, a shutdown delay for load balancers).
- For a database, the table in `src/schema.ts` and its first migration in
  `migrations/`, applied when the application starts.
- `package.json` scripts: `dev`, `start`, `test` and `typecheck`.

`--database` defaults to `sqlite`, which needs nothing installed. With
`postgres`, the app reads `DATABASE_URL` and its tests run when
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
- `--typecheck` also runs `tsc --noEmit --watch` beside the application,
  using the project's TypeScript.
- Options after `--` go to `node`, such as `-- --inspect`.

## `tessellation run`

```sh
tessellation run [--entry <entry>] [--profile <profile>] <command> [<arguments>]
```

Runs a command that the application adds with
[`provideCommand()`](../core#commands), as `node src/main.ts run <command>` does.
It loads `.env` and selects the config profile like `dev`. Without a command it
lists them. `tessellation run openapi openapi.json` comes with
`@tessellation/http`.

## From code

`scaffold()`, `dev()`, `runInApplication()` and `runCli()` are exported for tools that build on
them:

```ts
import { scaffold } from '@tessellation/cli';

scaffold({ directory: 'services/billing', database: 'postgres' });
```
