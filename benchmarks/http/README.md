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
