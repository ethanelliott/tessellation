<p align="center">
  <img src="icons/icon-512x512.png" alt="tessellation logo" height="140px"/>
</p>

<h1 align="center">Tessellation</h1>

<p align="center">
A framework for building Node.js applications in TypeScript.
</p>

<p align="center">
  <a href="https://ethanelliott.github.io/tessellation/"><strong>Documentation</strong></a> ·
  <a href="https://ethanelliott.github.io/tessellation/getting-started">Getting started</a> ·
  <a href="https://ethanelliott.github.io/tessellation/cookbook">Cookbook</a> ·
  <a href="https://ethanelliott.github.io/tessellation/api/">API reference</a>
</p>

# Packages

| Package                                       |                                                                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@tessellation/core`](packages/core)         | Dependency injection, configuration, lifecycle, logging, health, metrics, tracing, HTTP clients, caches, topics, queues, flags                       |
| [`@tessellation/http`](packages/http)         | Typed nested routes, validation, auth and sessions, WebSockets, uploads, OpenAPI, typed client, developer dashboard                                  |
| [`@tessellation/postgres`](packages/postgres) | PostgreSQL with safe SQL templates, ambient transactions, migrations, job queues, topics, metrics and tracing                                        |
| [`@tessellation/sqlite`](packages/sqlite)     | SQLite on `node:sqlite` with the same SQL templates, transactions and migrations, plus job queues and online backups                                 |
| [`@tessellation/oracle`](packages/oracle)     | Oracle Database, without Oracle's client libraries, with the same SQL templates, transactions, tables, migrations and job queues                     |
| [`@tessellation/orm`](packages/orm)           | Typed tables, queries, relations, search and aggregates, migrations generated from the definitions, drift checks                                     |
| [`@tessellation/bullmq`](packages/bullmq)     | Background jobs on BullMQ and Redis or Dragonfly: injected queues, traced workers, scheduled jobs that run once across instances                     |
| [`@tessellation/cli`](packages/cli)           | `tessellation new` scaffolds an application; `tessellation dev` runs it and restarts it on change; `tessellation doctor` checks it before production |
| [`@tessellation/redis`](packages/redis)       | One shared Redis connection, and stores for rate limits, caches, sessions and idempotency keys across instances                                      |
| [`@tessellation/mail`](packages/mail)         | Email over SMTP or any other service, with logs, metrics, tracing and a mailbox for tests                                                            |
| [`@tessellation/storage`](packages/storage)   | Files in S3 and compatible services, a local directory or memory, with signed URLs, metrics and tracing                                              |
| [`@tessellation/mcp`](packages/mcp)           | HTTP routes as tools for language models, over the Model Context Protocol, with their auth, validation and limits                                    |
| [`@tessellation/accounts`](packages/accounts) | User accounts over your own table: sign-up, password reset, sign-in links, two-factor codes and API keys                                             |
| [`@tessellation/admin`](packages/admin)       | An admin site made from your tables: search, add, change and delete rows in the browser                                                              |

[`apps/example`](apps/example) is a small API using all of it.

# Installation

Tessellation needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http
```

`@tessellation/http` installs uWebSockets.js from GitHub as an optional
dependency. If your package manager skips it, the server falls back to
`node:http`. pnpm 11 and later refuse such a dependency until you allow it, in
`pnpm-workspace.yaml`:

```yaml
blockExoticSubdeps: false
```

`tessellation new` writes that file for you.

[What is Tessellation?](docs/introduction.md) says how it works and when to use
something else, and [design principles](docs/design.md) why it is the way it is. [Getting started](docs/getting-started.md) builds a small API step by step,
from the first route to tests and production probes. The [cookbook](docs/cookbook.md)
has recipes for common tasks, and the [security](docs/security.md) and
[deployment](docs/deployment.md) guides cover going to production. The
[configuration reference](docs/config-reference.md) lists every setting.

Release notes are in [CHANGELOG.md](CHANGELOG.md). If you come from version 3,
read [Upgrading from 3 to 4](docs/upgrading-to-4.md).

In an Nx workspace, `nx migrate @tessellation/core@latest` updates all the
packages together, and `nx migrate --run-migrations` then rewrites your code for
the breaking changes that have a migration.
