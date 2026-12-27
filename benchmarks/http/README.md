# HTTP benchmarks

Compares `@tessellation/http` with other Node.js HTTP servers. Each one answers
`GET /users/:id` with the same small JSON object, and has 20 other routes.

```sh
bun nx bench http-benchmarks
```

`BENCH_DURATION`, `BENCH_CONNECTIONS` and `BENCH_WORKERS` change the load, and
`BENCH_ONLY=fastify,hono` runs only the servers with those words in their name.

## Results

Version 3.2.0 on Node.js 26.15.1, in December 2026. The average of three runs of
6 seconds, with 100 connections and 3 load threads:

| Server                         | Requests/s |  Lowest | Highest | p99 latency |
| ------------------------------ | ---------: | ------: | ------: | ----------: |
| uWebSockets.js, no framework   |    118,700 | 111,300 | 125,100 |      2–3 ms |
| `node:http`, no framework      |     68,500 |  65,000 |  72,400 |      3–4 ms |
| Tessellation, validated        |     66,300 |  65,200 |  68,300 |        4 ms |
| Tessellation                   |     62,700 |  60,800 |  65,900 |        4 ms |
| Fastify                        |     61,700 |  58,300 |  63,400 |        4 ms |
| Hono on `@hono/node-server`    |     57,700 |  56,900 |  59,300 |        4 ms |
| Tessellation, over `node:http` |     42,900 |  39,500 |  46,500 |        5 ms |

- The machine was a cloud server with 4 cores at 2.1 GHz, which also made the
  load. Compare the rows with each other, not with numbers from elsewhere.
- Runs of the same server differ by up to 18%, so Tessellation, with validation
  or without it, and Fastify are level.
- Tessellation runs with its defaults. It adds a request ID and security headers
  to each reply, which the other servers here do not.
- Tessellation uses uWebSockets.js unless it can't be loaded, as on Bun. The
  last row is what it does then.
