## 4.4.1 (2026-12-31)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **core:** stop at once on a signal while starting ([#387](https://github.com/ethanelliott/tessellation/pull/387))

## 4.3.0 (2026-12-30)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 4.2.1 (2026-12-30)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 4.2.0 (2026-12-29)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 4.1.1 (2026-12-29)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 4.1.0 (2026-12-29)

This was a version bump only for redis to align it with other projects, there were no code changes.

# 4.0.0 (2026-12-28)

### 🚀 Features

- **core:** find missing providers before a request does ([#345](https://github.com/ethanelliott/tessellation/pull/345))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

## 3.4.0 (2026-12-28)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **core:** keep the password of an invalid URL out of the error ([#305](https://github.com/ethanelliott/tessellation/pull/305))

## 3.2.0 (2026-12-26)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.1.1 (2026-12-26)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.1.0 (2026-12-26)

This was a version bump only for redis to align it with other projects, there were no code changes.

# 3.0.0 (2026-12-26)

### 🚀 Features

- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **http:** sign in with sessions and passwords, and issue JWTs ([#151](https://github.com/ethanelliott/tessellation/pull/151))
- **core:** tag cache entries and serve stale values while refreshing ([#140](https://github.com/ethanelliott/tessellation/pull/140))
- **http:** add idempotent() middleware for Idempotency-Key, with a Redis store ([#121](https://github.com/ethanelliott/tessellation/pull/121))
- **core:** add Cache with single-flight getOrSet, and a Redis backend in @tessellation/redis ([#119](https://github.com/ethanelliott/tessellation/pull/119))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))

### 🩹 Fixes

- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))

### ⚠️  Breaking Changes

- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for redis to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **http:** sign in with sessions and passwords, and issue JWTs ([#151](https://github.com/ethanelliott/tessellation/pull/151))
- **core:** tag cache entries and serve stale values while refreshing ([#140](https://github.com/ethanelliott/tessellation/pull/140))
- **http:** add idempotent() middleware for Idempotency-Key, with a Redis store ([#121](https://github.com/ethanelliott/tessellation/pull/121))
- **core:** add Cache with single-flight getOrSet, and a Redis backend in @tessellation/redis ([#119](https://github.com/ethanelliott/tessellation/pull/119))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))

### 🩹 Fixes

- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))

### ⚠️  Breaking Changes

- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))

## Before its first release

The packages share one version. `@tessellation/redis` is new; releases of the
other packages before it are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
