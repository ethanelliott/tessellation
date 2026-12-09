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

The [configuration reference](../../docs/config-reference.md#redis) lists
every setting.
