# @tessellation/redis

Redis, Valkey or Dragonfly for Tessellation: one shared connection with a
readiness check and graceful shutdown, and stores that let every instance of
an application share state. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/redis
```

```ts
await bootstrapApplication({
  providers: [provideRedis()],
});

const redis = inject(RedisClient);
await redis.redis.set(redis.key('greeting'), 'hello');
```

```yaml
redis:
  url: redis://localhost:6379
  password: ${file:/run/secrets/redis-password}
  prefix: my-app
```

`provideRedis()` connects on start, retrying `connectAttempts` times, and
adds a `redis-client` readiness check. `RedisClient.key(name)` puts a name
under the configured `prefix`, which every store here uses for its keys.

## Rate limits

`RedisRateLimitStore` keeps the counts of `rateLimit()` from
`@tessellation/http` in Redis, so every instance shares them:

```ts
providers: [
  provideRedis(),
  provide(RATE_LIMIT_STORE, { useClass: RedisRateLimitStore }),
  provideHttp(),
];
```

Each window is one key, `<prefix>:rate-limit:<limit>:<client>`, counted and
given its expiry in one atomic script. While Redis cannot be reached,
requests are let through, with one warning until it answers again.

## Cache

`provideRedis()` adds a `redis` backend for the `Cache` that `provideCache()`
from `@tessellation/core` provides. Choose it in config, and every instance
shares entries:

```yaml
cache:
  backend: redis
  ttl: 5m
```

```ts
const project = await inject(Cache).getOrSet(`project:${id}`, () =>
  projects.find(id),
);
```

Entries live under `<prefix>:cache:`, and the keys of each tag in a sorted set
under `<prefix>:cache-tag:`. Entries expire with Redis's own TTL, and are
read as a miss when Redis is down, so the cache never takes the application
with it.

## Locks

`provideRedis()` also adds a `redis` backend for core's
[`Locks`](../core#locks), so that a lock covers every instance:

```yaml
locks:
  backend: redis
```

Locks live under `<prefix>:lock:`. They are kept on one Redis server: if it
fails over to a replica that missed the last writes, two instances can hold
one lock for a moment.

## Idempotency keys

`RedisIdempotencyStore` keeps the keys of `idempotent()` from
`@tessellation/http` in Redis, so a retry that reaches another instance is
still answered with the first response:

```ts
providers: [
  provideRedis(),
  provide(IDEMPOTENCY_STORE, { useClass: RedisIdempotencyStore }),
];
```

A request claims its key with `SET NX`, so only one instance runs it. Keys
live under `<prefix>:idempotency:` and expire with Redis's own TTL.

## Sessions

`RedisSessionStore` keeps the sessions of `sessionAuth()` from
`@tessellation/http` in Redis, so every instance knows them and they outlive a
restart:

```ts
providers: [
  provideRedis(),
  provide(SESSION_STORE, { useClass: RedisSessionStore }),
];
```

Sessions live under `<prefix>:session:` and expire with Redis's own TTL. A
sorted set under `<prefix>:sessions-of:` lists each principal's, for
`signOutEverywhere()`. When Redis is down, requests with a session cookie fail.

The [configuration reference](../../docs/config-reference.md#redis) lists
every setting.
