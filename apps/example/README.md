# Example: projects and tasks API

A small app using Tessellation end to end: configuration profiles, typed
nested routes, auth, PostgreSQL with migrations, an exclusive scheduled job,
WebSockets, health probes and graceful shutdown.

```sh
docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18
bun nx serve example
```

It connects to `postgres://postgres:postgres@localhost:5432/postgres` unless
`DATABASE_URL` is set.

- API: http://localhost:3000/api
- Swagger UI: http://localhost:3000/docs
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

## Docker and Kubernetes

```sh
docker build -f apps/example/Dockerfile -t example-projects .
apps/example/deploy/smoke-test.sh
kubectl apply -f apps/example/deploy/kubernetes.yaml
```
