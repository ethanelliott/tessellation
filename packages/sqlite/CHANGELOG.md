## 4.4.1 (2026-12-31)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 4.3.0 (2026-12-30)

### 🚀 Features

- **orm:** compare the tables with a database in check --database ([#378](https://github.com/ethanelliott/tessellation/pull/378))

## 4.2.1 (2026-12-30)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 4.2.0 (2026-12-29)

### 🚀 Features

- **orm:** choose the columns that a write returns ([#372](https://github.com/ethanelliott/tessellation/pull/372))

## 4.1.1 (2026-12-29)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 4.1.0 (2026-12-29)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

# 4.0.0 (2026-12-28)

### 🚀 Features

- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- ⚠️  make mistakes loud and common code short ([#331](https://github.com/ethanelliott/tessellation/pull/331))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- make mistakes loud and common code short  ([#331](https://github.com/ethanelliott/tessellation/pull/331))

## 3.4.0 (2026-12-28)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **sqlite:** keep hand-written rules when a table is rebuilt ([#310](https://github.com/ethanelliott/tessellation/pull/310))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **orm:** list migrations for compiled programs, and notice missing ones ([#288](https://github.com/ethanelliott/tessellation/pull/288))
- **core:** list and undo migrations from the application ([#286](https://github.com/ethanelliott/tessellation/pull/286))

### 🩹 Fixes

- **orm:** limit how many words a search looks for ([#273](https://github.com/ethanelliott/tessellation/pull/273))

## 3.1.1 (2026-12-26)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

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

- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))
- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **orm:** views and materialized views ([#194](https://github.com/ethanelliott/tessellation/pull/194))
- **orm:** filter by values within json columns ([#193](https://github.com/ethanelliott/tessellation/pull/193))
- **orm:** find the nearest vectors ([#165](https://github.com/ethanelliott/tessellation/pull/165))
- **orm:** search text columns ([#164](https://github.com/ethanelliott/tessellation/pull/164))
- **orm:** add soft delete and version checks ([#161](https://github.com/ethanelliott/tessellation/pull/161))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **orm:** run functions after commit and stream large results ([#150](https://github.com/ethanelliott/tessellation/pull/150))
- **orm:** add decimal and array columns, and check constraints ([#149](https://github.com/ethanelliott/tessellation/pull/149))
- **orm:** filter by related rows and relate tables many to many ([#148](https://github.com/ethanelliott/tessellation/pull/148))
- **orm:** upsert many, ignore conflicts, nest relations and lock rows ([#137](https://github.com/ethanelliott/tessellation/pull/137))
- ⚠️  **orm:** add select, keyset page(), aggregate(), increment() and sql conditions ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **orm:** add testTransaction() to postgres and sqlite, and factory() for test and seed rows ([#123](https://github.com/ethanelliott/tessellation/pull/123))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** one registration rule for define*: configured things are provided ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **db:** one() expects at most one row; first() takes the first ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  **orm:** keep the ORM's public index to what applications use ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- ⚠️  defineDatabase() for several databases per app ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))
- **sqlite:** add @tessellation/sqlite ([#31](https://github.com/ethanelliott/tessellation/pull/31))

### 🩹 Fixes

- **sqlite:** read integers beyond 2^53 ([#203](https://github.com/ethanelliott/tessellation/pull/203))
- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))

### 🔥 Performance

- **sqlite:** plan a query once, not each time it runs ([#205](https://github.com/ethanelliott/tessellation/pull/205))
- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- defineDatabase() for several databases per app  ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for sqlite to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))
- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **orm:** views and materialized views ([#194](https://github.com/ethanelliott/tessellation/pull/194))
- **orm:** filter by values within json columns ([#193](https://github.com/ethanelliott/tessellation/pull/193))
- **orm:** find the nearest vectors ([#165](https://github.com/ethanelliott/tessellation/pull/165))
- **orm:** search text columns ([#164](https://github.com/ethanelliott/tessellation/pull/164))
- **orm:** add soft delete and version checks ([#161](https://github.com/ethanelliott/tessellation/pull/161))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **orm:** run functions after commit and stream large results ([#150](https://github.com/ethanelliott/tessellation/pull/150))
- **orm:** add decimal and array columns, and check constraints ([#149](https://github.com/ethanelliott/tessellation/pull/149))
- **orm:** filter by related rows and relate tables many to many ([#148](https://github.com/ethanelliott/tessellation/pull/148))
- **orm:** upsert many, ignore conflicts, nest relations and lock rows ([#137](https://github.com/ethanelliott/tessellation/pull/137))
- ⚠️  **orm:** add select, keyset page(), aggregate(), increment() and sql conditions ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **orm:** add testTransaction() to postgres and sqlite, and factory() for test and seed rows ([#123](https://github.com/ethanelliott/tessellation/pull/123))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** one registration rule for define*: configured things are provided ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **db:** one() expects at most one row; first() takes the first ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  **orm:** keep the ORM's public index to what applications use ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- ⚠️  defineDatabase() for several databases per app ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))
- **sqlite:** add @tessellation/sqlite ([#31](https://github.com/ethanelliott/tessellation/pull/31))

### 🩹 Fixes

- **sqlite:** read integers beyond 2^53 ([#203](https://github.com/ethanelliott/tessellation/pull/203))
- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))

### 🔥 Performance

- **sqlite:** plan a query once, not each time it runs ([#205](https://github.com/ethanelliott/tessellation/pull/205))
- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- defineDatabase() for several databases per app  ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## Before 3.0.0

The packages share one version. `@tessellation/sqlite` was not released before
3.0.0; releases of the other packages before then are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
