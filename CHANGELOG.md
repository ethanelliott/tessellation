## 2.4.0 (2026-12-05)

### 🚀 Features

- run jobs on one replica only ([#16](https://github.com/ethanelliott/tessellation/pull/16))
- **http:** cookies, with safe defaults and several Set-Cookie headers ([#14](https://github.com/ethanelliott/tessellation/pull/14))
- **postgres:** transaction retries and safer migrations ([#15](https://github.com/ethanelliott/tessellation/pull/15))

## 2.3.0 (2026-12-05)

### 🚀 Features

- production hardening for crashes, logs, keep-alive and health probes ([#13](https://github.com/ethanelliott/tessellation/pull/13))

## 2.2.0 (2026-12-05)

### 🚀 Features

- **http:** one error model for every response, with error chains ([#12](https://github.com/ethanelliott/tessellation/pull/12))

## 2.1.1 (2026-12-05)

### 🩹 Fixes

- harden the request pipeline, jobs, DI, auth and transactions ([#11](https://github.com/ethanelliott/tessellation/pull/11))

## 2.1.0 (2026-11-29)

### 🚀 Features

- **http:** make the JWKS cooldown and cache age jwtAuth() options ([#5](https://github.com/ethanelliott/tessellation/pull/5))

# 2.0.0 (2026-11-29)

A rewrite from scratch around functional providers and `inject()`-based
dependency injection: no decorators and no `reflect-metadata`. It shares no
code with the 0.0.x releases of `@tessellation/core`. Requires Node.js 26.

### 🚀 Features

- **core:** dependency injection with `inject()`, `provide()` and
  root-provided classes; application lifecycle with graceful shutdown
- **core:** configuration with schemas, profiles and placeholders
- **core:** structured logging with a log context, health probes, Prometheus
  metrics, tracing with W3C trace context and OTLP export, `AsyncContext` and
  scheduled jobs
- **http:** new package `@tessellation/http`: typed nested routes with
  validation, on uWebSockets.js or `node:http`
- **http:** OpenAPI 3.1 and Swagger UI, CORS, request ids, cancellation,
  compression, security headers, rate limiting, ETags and in-process requests
- **http:** authentication (JWT and API keys), authorization, request metrics
  and WebSockets
- **postgres:** new package `@tessellation/postgres`: a pooled client with
  injection-safe SQL templates, ambient transactions, migrations, readiness,
  metrics and tracing
