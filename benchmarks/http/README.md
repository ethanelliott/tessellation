# HTTP benchmarks

Compares `@tessellation/http` with raw `node:http`, raw uWebSockets.js,
Fastify and Hono. Every server answers `GET /users/:id` with a small JSON
body, with 20 other routes registered so routing does real work.

```sh
pnpm nx bench http-benchmarks
BENCH_ONLY=tessellation,fastify BENCH_DURATION=20 pnpm nx bench http-benchmarks
```

| Variable            | Default | Meaning                                    |
| ------------------- | ------- | ------------------------------------------ |
| `BENCH_DURATION`    | 10      | Seconds per server (after a 2s warm-up)    |
| `BENCH_CONNECTIONS` | 100     | Concurrent connections                     |
| `BENCH_WORKERS`     | 4       | Load generator threads                     |
| `BENCH_ONLY`        | all     | Comma-separated substrings of server names |

The load generator runs on the same machine, so compare servers within one
run rather than across machines. It needs several threads: a single
autocannon thread saturates around 90k requests/s, below what
uWebSockets.js can serve.

## The engine alone

`engine.mjs` hands requests to the engine in memory, with no sockets or
transport, and reports requests per second for a few configurations
(defaults, request ids and security headers off, validated params and
response, two middleware). With no network or load generator in the way it
is far steadier than a load test, so use it to compare changes to the
request path: run it on both versions, interleaved, and compare medians.

```sh
pnpm nx build http && node engine.mjs
ENGINE_ONLY=defaults ENGINE_SECONDS=5 node engine.mjs
```
