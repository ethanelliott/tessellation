## 4.4.1 (2026-12-31)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **oracle:** end queries inside interruptible() ([#393](https://github.com/ethanelliott/tessellation/pull/393))
- **orm:** stop waiting for the migration lock on a signal ([#388](https://github.com/ethanelliott/tessellation/pull/388))
- **core:** stop at once on a signal while starting ([#387](https://github.com/ethanelliott/tessellation/pull/387))

## 4.3.0 (2026-12-30)

### 🚀 Features

- **orm:** compare the tables with a database in check --database ([#378](https://github.com/ethanelliott/tessellation/pull/378))

## 4.2.1 (2026-12-30)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 4.2.0 (2026-12-29)

### 🚀 Features

- **orm:** choose the columns that a write returns ([#372](https://github.com/ethanelliott/tessellation/pull/372))

## 4.1.1 (2026-12-29)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 4.1.0 (2026-12-29)

This was a version bump only for oracle to align it with other projects, there were no code changes.

# 4.0.0 (2026-12-28)

### 🚀 Features

- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- ⚠️  make mistakes loud and common code short ([#331](https://github.com/ethanelliott/tessellation/pull/331))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- make mistakes loud and common code short  ([#331](https://github.com/ethanelliott/tessellation/pull/331))

## 3.4.0 (2026-12-28)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **orm:** warn when a replaced column loses hand-written rules ([#312](https://github.com/ethanelliott/tessellation/pull/312))
- **core:** keep the password of an invalid URL out of the error ([#305](https://github.com/ethanelliott/tessellation/pull/305))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **orm:** list migrations for compiled programs, and notice missing ones ([#288](https://github.com/ethanelliott/tessellation/pull/288))
- **core:** list and undo migrations from the application ([#286](https://github.com/ethanelliott/tessellation/pull/286))

## 3.1.1 (2026-12-26)

### 🩹 Fixes

- **oracle:** say in generated migrations that times are taken for UTC ([#252](https://github.com/ethanelliott/tessellation/pull/252))

## 3.1.0 (2026-12-26)

### 🚀 Features

- **orm:** adopt an existing database, with defaults in SQL ([#247](https://github.com/ethanelliott/tessellation/pull/247))
- **cli:** look for mistakes before production with doctor ([#235](https://github.com/ethanelliott/tessellation/pull/235))
- **orm:** take migrations given in code ([#244](https://github.com/ethanelliott/tessellation/pull/244))
- **core:** export metrics as deltas over OTLP, with their unit ([#236](https://github.com/ethanelliott/tessellation/pull/236))

### 🩹 Fixes

- **orm:** take updatedAt() and deletedAt() from the database's clock ([#243](https://github.com/ethanelliott/tessellation/pull/243))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **oracle:** job queues, durable steps and locks ([#208](https://github.com/ethanelliott/tessellation/pull/208))
- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))

### 🩹 Fixes

- install the types of the database drivers with postgres and oracle ([#217](https://github.com/ethanelliott/tessellation/pull/217))

## 3.0.0-rc.3 (2026-12-26)

### 🩹 Fixes

- install the types of the database drivers with postgres and oracle ([#217](https://github.com/ethanelliott/tessellation/pull/217))

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for oracle to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **oracle:** job queues, durable steps and locks ([#208](https://github.com/ethanelliott/tessellation/pull/208))
- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))

## Before its first release

The packages share one version. `@tessellation/oracle` is new; releases of the
other packages before it are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
