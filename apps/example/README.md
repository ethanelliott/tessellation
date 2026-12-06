# Example: projects and tasks API

A small app using Tessellation end to end: configuration files with a
profile, typed nested routes, validation, request-scoped auth, middleware,
CORS, Swagger UI, PostgreSQL with migrations and transactions, a scheduled
job that runs on one replica, health probes, structured logging and graceful
shutdown. It is plain TypeScript run directly by Node (no build step for the
app).

```sh
docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18
pnpm nx serve example        # builds the packages, then runs src/main.ts
```

It connects to `postgres://postgres:postgres@localhost:5432/postgres` unless
`DATABASE_URL` says otherwise, and applies `migrations/` on start.

- API: http://localhost:3000/api
- Swagger UI: http://localhost:3000/docs
- Probes and metrics: http://localhost:8081/livez, /readyz and /metrics

## Try it

```sh
curl -X POST localhost:3000/api/projects \
  -H 'content-type: application/json' -H 'x-api-key: dev-key-ada' \
  -d '{"name":"Launch"}'

curl -X POST localhost:3000/api/projects/<id>/tasks \
  -H 'content-type: application/json' -H 'x-api-key: dev-key-grace' \
  -d '{"title":"Write docs"}'

curl 'localhost:3000/api/projects/<id>/tasks?done=false'
curl localhost:3000/api/me -H 'x-api-key: dev-key-ada'
```

## What to look at

| File                             | Shows                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `config/application.yaml`        | Sections for core (`application`, `logging`, `health`, `http`) and the app (`auth`, `projects`); `${env:...:-default}` placeholders |
| `config/application-prod.yaml`   | A profile: JSON logs, a shutdown delay for Kubernetes, API keys from mounted secret files (`${file:...}`)                           |
| `src/config.ts`                  | The app's own config sections, defined with Zod                                                                                     |
| `src/app.ts`                     | The whole app as a list of providers: health server, config sections, the database, an exclusive job, HTTP with global middleware   |
| `src/auth.ts`                    | `CurrentUser`, created once per request from the `x-api-key` header, and middleware requiring it                                    |
| `migrations/`                    | The schema, applied on start in name order, each file once                                                                          |
| `src/projects/project-store.ts`  | A service provided in root without registration: `sql` queries, and a transaction that locks a row to enforce the task limit        |
| `src/projects/project-routes.ts` | Nested routes with validated params, response schemas and request-scoped providers                                                  |
| `src/projects/task-routes.ts`    | Routes in another file, included under `/projects/:projectId` with type-checked params                                              |
| `src/app.spec.ts`                | End-to-end tests that boot the app with config given in code                                                                        |

`ProjectStore` keeps an `auditTrail` on each project that the response
schemas do not declare, so it is never sent.

The tests run the app against [PGlite](https://pglite.dev) (PostgreSQL
compiled to WebAssembly, behind the Postgres wire protocol), so they need no
database server; so does `scripts/openapi.ts`.

## Profiles

`TESSELLATION_PROFILES=prod pnpm nx serve example` merges
`application-prod.yaml` over `application.yaml`. Locally the secret files it
names do not exist, so the app refuses to start and says which keys are
missing; that is the point of validating configuration up front.

## Live updates

```sh
websocat ws://localhost:3000/api/projects/<id>/live   # then add or update a task
```

## Docker and Kubernetes

```sh
docker build -f apps/example/Dockerfile -t example-projects .
apps/example/deploy/smoke-test.sh   # optional: run it as Kubernetes would
kubectl apply -f apps/example/deploy/kubernetes.yaml
```

The image runs the `prod` profile as a non-root user, with only the
uWebSockets.js binary for its platform (about 20 MB of dependencies).
`deploy/kubernetes.yaml` wires the startup, readiness and liveness probes to
the health server, Prometheus scraping to `/metrics`, API keys and the
database URL from Secrets mounted where `application-prod.yaml` reads them,
and a termination grace
period that covers `shutdownDelay` plus `shutdownTimeout`. Set
`OTLP_TRACES_URL` to export traces.

`deploy/smoke-test.sh` runs the image with the manifest's restrictions (a
read-only root filesystem, no capabilities, secrets from mounted files) next
to a PostgreSQL container, checks the probes, a few API calls and the
migrations, and checks that SIGTERM shuts it down cleanly. CI runs it whenever something that goes into the image changes.
