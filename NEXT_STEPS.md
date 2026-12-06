# Next steps

Where the v2 rewrite stands, and what to pick up next.

## To verify

- [x] **Docker image.** Built and run under the manifest's restrictions
      (read-only root filesystem, no capabilities): only the platform's
      uWebSockets.js binary is kept, and the app serves requests and shuts
      down cleanly. The Docker workflow now checks this in CI with
      `apps/example/deploy/smoke-test.sh`.
- [x] **OpenAPI validation.** `pnpm nx lint-openapi example` generates the
      example's document and lints it with a pinned Redocly CLI
      (`apps/example/redocly.yaml`), in CI and before every release.

## Features

- [x] **Background jobs on BullMQ.** `@tessellation/bullmq`: injected
      queues, workers with DI, logs, metrics and tracing, and
      `provideJobScheduler()` for scheduled jobs that run once across
      instances. Tested on Redis 8 and Dragonfly 2.1.
- [x] **Run a job on one replica only.** Jobs with `exclusive: true` take a
      `JOB_LOCK`; `provideJobLock()` from `@tessellation/postgres` keeps
      leases in a table, so a cron run happens once across instances.
- [x] **Configurable JWKS refresh interval.** `jwtAuth()` takes `jwksCooldown`
      (unknown key ids, 30 seconds) and `jwksMaxAge` (cached keys, 10 minutes).
- [x] **Postgres in the example app**, replacing the in-memory store, with
      migrations, a row-locking transaction and an exclusive job, tested
      against PGlite and smoke-tested in Docker against PostgreSQL 18.
- [x] **WebSocket idle timeout on `node:http`.** The `ws` transport pings
      quiet clients and closes those that stop answering, as uWebSockets.js
      does; `idleTimeout: 0` turns it off on both.
- [x] **Document 429 responses** on rate-limited routes (global or per
      route) in OpenAPI, along with 401, 403, 413 and 415, and
      `documentErrors()` for custom middleware. Redocly's
      `operation-4xx-response` is back on for the example.
- [x] **Body parsers** for forms and multipart uploads: routes opt in with
      `accepts: ['form', 'multipart']`.
- [x] **Streaming responses**: `stream()` and `sse()`, with backpressure.
- [x] **Streaming request bodies**: `body: upload({ limit, types })` hands
      the handler the body as it arrives, with backpressure, so uploads
      larger than `http.bodyLimit` go to storage without being held in
      memory.

## Performance

- [x] **A faster request path.** The engine handles 50 to 100% more
      requests per second in memory (`benchmarks/http/engine.mjs`): headers
      the framework adds are checked once at startup instead of per
      response, synchronous replies and schemas skip promises, and there is
      no `WeakSet` entry per request. Over `node:http`, from about 63% of raw
      `node:http` to about 72%.
- [ ] **Re-measure against raw uWebSockets.js** (it was 85% with request ids
      and security headers off, 74% with the defaults) with
      `pnpm nx bench http-benchmarks`, where uWebSockets.js installs, and
      update the numbers in the http README. Remaining candidates: cheaper
      request-id log scopes (`AsyncLocalStorage.run` is now the largest
      cost of the defaults), fewer header copies in the transports.

## Release

- [x] **Publish to npm.** `nx release` versions, changelogs and publishes
      `@tessellation/core`, `@tessellation/http` and `@tessellation/postgres`
      together from `.github/workflows/release.yml`, run by hand.
      See CONTRIBUTING.md.
- [x] **Finish npm setup.** 2.0.0 is published; every package uses trusted
      publishing (no npm token) with token publishing disallowed.
- [x] **Squash-merge with the PR title.**
- [ ] **Deprecate the `0.0.0-stage` placeholders** that staged publishing left
      on `@tessellation/http` and `@tessellation/postgres` (optional, needs an
      npm login): `npm deprecate @tessellation/http@0.0.0-stage "Placeholder; use 2.x"`.
- [x] **Move to ESLint 10** and update Nx to 24.1.
- [x] **Remove `.verdaccio/`.** `pnpm nx check-packages` packs, installs and
      runs the packages instead.

## Housekeeping

- [ ] The uncommitted work from the old `test` branch is in a git stash
      (`pre-v2 uncommitted work (safe to drop)`); drop it once you are sure:
      `git stash list`, then `git stash drop stash@{n}`.
- [ ] Delete the `test` branch (two old commits, "TEST" and "updating") if it is
      no longer needed.
