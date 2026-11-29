# Next steps

Where the v2 rewrite stands, and what to pick up next.

## To verify

- [ ] **Docker image.** `pnpm deploy`, the binary pruning step and the
      Kubernetes YAML were checked locally, but `docker build` was not run
      (Docker was not available). Check the Linux uWebSockets.js binary is the
      one kept, and that the app runs under `readOnlyRootFilesystem` (commands
      below).
- [ ] **OpenAPI validation.** The generated document is covered by our own
      structural tests only. Add a pinned validator (for example
      `@redocly/cli` as a dev dependency) and lint the example's spec in CI.

```sh
docker build -f apps/example/Dockerfile -t example-projects .
docker run -p 3000:3000 -p 8081:8081 -e TESSELLATION_PROFILES= example-projects
```

## Features

- [ ] **Run a job on one replica only.** Jobs run on every replica unless
      `jobs.enabled: false`. Add an optional lock (Postgres advisory locks, via
      `@tessellation/postgres`) so a run happens exactly once across instances.
- [ ] **Configurable JWKS refresh interval.** Unknown key ids refresh the JWKS
      at most every 30 seconds; make it a `jwtAuth()` option.
- [ ] **Postgres in the example app**, replacing the in-memory store, with
      migrations and transactions (tested against PGlite).
- [ ] **WebSocket idle timeout on `node:http`.** `http.websocket.idleTimeout`
      only applies on uWebSockets.js; add ping/pong heartbeats for the `ws`
      transport.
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
- [ ] **Finish npm setup** (one-time, needs an npmjs.com login): add an
      `NPM_TOKEN` secret for the first publish of the two new packages, then
      switch every package to trusted publishing and delete the token. Steps
      in CONTRIBUTING.md.
- [ ] **Squash-merge with the PR title.** Set the repository's squash commit
      title to "Pull request title" (it is "commit or PR title" today), so the
      checked PR title is always the commit releases are worked out from.
- [ ] **Move to ESLint 10** (ESLint 9 is deprecated) and update Nx (24.0 → 24.1+).
- [x] **Remove `.verdaccio/`.** `pnpm nx check-packages` packs, installs and
      runs the packages instead.

## Housekeeping

- [ ] The uncommitted work from the old `test` branch is in a git stash
      (`pre-v2 uncommitted work (safe to drop)`); drop it once you are sure:
      `git stash list`, then `git stash drop stash@{n}`.
- [ ] Delete the `test` branch (two old commits, "TEST" and "updating") if it is
      no longer needed.
