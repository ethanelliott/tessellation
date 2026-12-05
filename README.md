<p align="center">
  <img src="icons/icon-512x512.png" alt="tessellation logo" height="140px"/>
</p>

<h1 align="center">Tessellation</h1>

<p align="center">
A framework for building Node.js applications in TypeScript.
</p>

# About

A tessellation is a covering of a surface using geometric shapes, with no
overlaps and no gaps.

Tessellation lets you build a backend by composing self-contained modules
rather than wiring every piece by hand. Each module owns one concern, declares
what it provides and what it needs, and fits cleanly against the others.

> **v2** is a rewrite from scratch around functional providers and
> `inject()`-based dependency injection — no decorators, no `reflect-metadata`.
> The original 2022 implementation (0.0.x) lives in the git history.

# Packages

| Package                                       |                                                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [`@tessellation/core`](packages/core)         | Dependency injection, configuration, lifecycle, logging, health probes, metrics, tracing, scheduled jobs                         |
| [`@tessellation/http`](packages/http)         | Typed nested routes, validation, auth, WebSockets, OpenAPI and Swagger UI, on uWebSockets.js or `node:http`                      |
| [`@tessellation/postgres`](packages/postgres) | PostgreSQL with safe SQL templates, ambient transactions, migrations, readiness, metrics and tracing                             |
| [`@tessellation/bullmq`](packages/bullmq)     | Background jobs on BullMQ and Redis or Dragonfly: injected queues, traced workers, scheduled jobs that run once across instances |

[`apps/example`](apps/example) is a small API using all of it, and
[`benchmarks/http`](benchmarks/http) compares the HTTP layer with other servers.

# Installation

Tessellation needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http
```

`@tessellation/http` installs uWebSockets.js from GitHub as an optional
dependency, since it is not on the npm registry. If your package manager skips
it, the server falls back to `node:http`.

Releases and their notes are in [CHANGELOG.md](CHANGELOG.md); each package
also ships a CHANGELOG.md of its own changes.

# Development

```sh
pnpm install
pnpm nx run-many -t build test lint typecheck
pnpm nx serve example
pnpm nx bench http-benchmarks
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for commit messages and how releases
work.
