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
- [ ] **Run core jobs on one replica only.** Add `once: true` to
      `provideJob()`, backed by `@tessellation/bullmq` job schedulers, so
      existing jobs keep their config, status and metrics. A job marked `once`
      without a backend should fail at startup.
- [x] **Configurable JWKS refresh interval.** `jwtAuth()` takes `jwksCooldown`
      (unknown key ids, 30 seconds) and `jwksMaxAge` (cached keys, 10 minutes).
- [ ] **Postgres in the example app**, replacing the in-memory store, with
      migrations and transactions (tested against PGlite).
- [ ] **WebSocket idle timeout on `node:http`.** `http.websocket.idleTimeout`
      only applies on uWebSockets.js; add ping/pong heartbeats for the `ws`
      transport.
- [ ] **Document 429 responses** on rate-limited routes (global or per
      route) in OpenAPI. Then turn Redocly's `operation-4xx-response` back on
      for the example.
- [ ] **Body parsers** for forms and multipart uploads (only JSON today).
- [ ] **Streaming responses** (server-sent events, large downloads); responses
      are fully buffered today.

## Performance

- [ ] **Close the gap to raw uWebSockets.js.** We serve 85% of raw uWS with
      request ids and security headers off, 74% with the defaults. Candidates:
      skip async overhead when a handler and its middleware are synchronous,
      copy fewer headers per request, cheaper request-id log scopes.
      Measure each with `pnpm nx bench http-benchmarks`.

## Release

- [x] **Publish to npm.** `nx release` versions, changelogs and publishes
      `@tessellation/core`, `@tessellation/http` and `@tessellation/postgres`
      together from `.github/workflows/release.yml` on every push to main.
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
