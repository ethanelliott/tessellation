# Example: projects and tasks API

A small app using Tessellation end to end: configuration profiles, typed
nested routes, auth, PostgreSQL with migrations, an exclusive scheduled job,
WebSockets, health probes and graceful shutdown.

```sh
docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18
bun nx serve example
```

Add some sample data with `node src/main.ts run seed`, in `apps/example`.

It connects to `postgres://postgres:postgres@localhost:5432/postgres` unless
`DATABASE_URL` is set.

- API: http://localhost:3000/api
- Swagger UI: http://localhost:3000/docs
- Development dashboard: http://localhost:3000/dashboard
- Probes and metrics: http://localhost:8081/livez, /readyz and /metrics

```sh
curl -X POST localhost:3000/api/projects \
  -H 'content-type: application/json' -H 'x-api-key: dev-key-ada' \
  -d '{"name":"Launch"}'

curl 'localhost:3000/api/projects/<id>/tasks?done=false'
websocat ws://localhost:3000/api/projects/<id>/live
```

`TESSELLATION_PROFILES=prod` merges `config/application-prod.yaml` over
`config/application.yaml`.

## Code

- `src/app.ts`: the application: every provider, in one list. `src/main.ts` runs it.
- `src/config.ts`: the `auth` and `projects` config sections, as zod schemas.
- `src/projects/schema.ts`: the tables, with `@tessellation/orm`. Start-up
  compares them with the database after migrations run.
- `src/projects/project-store.ts`: queries through `db.from(table)`, a
  transaction that locks the project, and `ProjectEvents` published after
  commit.
- `src/projects/*-routes.ts`: typed nested routes. Handlers validate, call the
  store and return what it returns; `/live` subscribes a WebSocket to
  `ProjectEvents`.
- `src/app.spec.ts`: end-to-end tests with `createTestApplication()` and
  `testClient()`, against PGlite.

After changing a table, write the migration with:

```sh
bun tessellation-postgres generate <name> --schema src/projects/schema.ts
```

## Docker and Kubernetes

```sh
docker build -f apps/example/Dockerfile -t example-projects .
apps/example/deploy/smoke-test.sh
kubectl apply -f apps/example/deploy/kubernetes.yaml
```
