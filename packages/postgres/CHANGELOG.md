## 4.4.1 (2026-12-31)

This was a version bump only for postgres to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **postgres:** end queries inside interruptible() on the server ([#391](https://github.com/ethanelliott/tessellation/pull/391))
- **orm:** stop waiting for the migration lock on a signal ([#388](https://github.com/ethanelliott/tessellation/pull/388))
- **core:** stop at once on a signal while starting ([#387](https://github.com/ethanelliott/tessellation/pull/387))

### 🩹 Fixes

- **postgres:** survive a connection that drops during a transaction ([#390](https://github.com/ethanelliott/tessellation/pull/390))

## 4.3.0 (2026-12-30)

### 🚀 Features

- **orm:** compare the tables with a database in check --database ([#378](https://github.com/ethanelliott/tessellation/pull/378))

## 4.2.1 (2026-12-30)

### 🩹 Fixes

- **postgres:** find the functions of extensions among tables with --url ([#377](https://github.com/ethanelliott/tessellation/pull/377))

## 4.2.0 (2026-12-29)

### 🚀 Features

- **orm:** choose the columns that a write returns ([#372](https://github.com/ethanelliott/tessellation/pull/372))

## 4.1.1 (2026-12-29)

### 🩹 Fixes

- **postgres:** keep the numbers of a real column when its type changes ([#361](https://github.com/ethanelliott/tessellation/pull/361))

## 4.1.0 (2026-12-29)

### 🚀 Features

- **postgres:** show whether the notification listener is connected ([#355](https://github.com/ethanelliott/tessellation/pull/355))

### 🩹 Fixes

- **postgres:** listen with a password that is set on its own ([#351](https://github.com/ethanelliott/tessellation/pull/351))

# 4.0.0 (2026-12-28)

### 🚀 Features

- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- ⚠️  make mistakes loud and common code short ([#331](https://github.com/ethanelliott/tessellation/pull/331))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- make mistakes loud and common code short  ([#331](https://github.com/ethanelliott/tessellation/pull/331))

## 3.4.0 (2026-12-28)

### 🚀 Features

- **orm:** add timestamp({ timeZone: false }) ([#330](https://github.com/ethanelliott/tessellation/pull/330))

### 🩹 Fixes

- **postgres:** write baselines that compile with noUncheckedIndexedAccess ([#319](https://github.com/ethanelliott/tessellation/pull/319))

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **orm:** warn when a replaced column loses hand-written rules ([#312](https://github.com/ethanelliott/tessellation/pull/312))
- **postgres:** record a job's error when its message has a NUL ([#302](https://github.com/ethanelliott/tessellation/pull/302))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **postgres:** write the first migration from an existing database ([#289](https://github.com/ethanelliott/tessellation/pull/289))
- **orm:** list migrations for compiled programs, and notice missing ones ([#288](https://github.com/ethanelliott/tessellation/pull/288))
- **core:** list and undo migrations from the application ([#286](https://github.com/ethanelliott/tessellation/pull/286))
- **postgres:** start a database for tests ([#285](https://github.com/ethanelliott/tessellation/pull/285))
- **orm:** let relations say in what order their rows come ([#282](https://github.com/ethanelliott/tessellation/pull/282))

## 3.1.1 (2026-12-26)

This was a version bump only for postgres to align it with other projects, there were no code changes.

## 3.1.0 (2026-12-26)

### 🚀 Features

- **orm:** adopt an existing database, with defaults in SQL ([#247](https://github.com/ethanelliott/tessellation/pull/247))
- **cli:** look for mistakes before production with doctor ([#235](https://github.com/ethanelliott/tessellation/pull/235))
- **orm:** take migrations given in code ([#244](https://github.com/ethanelliott/tessellation/pull/244))
- **core:** export metrics as deltas over OTLP, with their unit ([#236](https://github.com/ethanelliott/tessellation/pull/236))

### 🩹 Fixes

- **postgres:** query one at a time on the connection that listens ([#248](https://github.com/ethanelliott/tessellation/pull/248))
- **orm:** take updatedAt() and deletedAt() from the database's clock ([#243](https://github.com/ethanelliott/tessellation/pull/243))
- **postgres:** convert timestamps without a zone as UTC in generated migrations ([#240](https://github.com/ethanelliott/tessellation/pull/240))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **orm:** views and materialized views ([#194](https://github.com/ethanelliott/tessellation/pull/194))
- **orm:** filter by values within json columns ([#193](https://github.com/ethanelliott/tessellation/pull/193))
- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- **orm:** find the nearest vectors ([#165](https://github.com/ethanelliott/tessellation/pull/165))
- **orm:** search text columns ([#164](https://github.com/ethanelliott/tessellation/pull/164))
- **postgres:** read from replicas ([#162](https://github.com/ethanelliott/tessellation/pull/162))
- **postgres:** run jobs after other jobs, with their results ([#158](https://github.com/ethanelliott/tessellation/pull/158))
- **postgres:** add job queues in PostgreSQL ([#157](https://github.com/ethanelliott/tessellation/pull/157))
- **orm:** add soft delete and version checks ([#161](https://github.com/ethanelliott/tessellation/pull/161))
- **postgres:** carry topics between instances without Redis ([#156](https://github.com/ethanelliott/tessellation/pull/156))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **orm:** run functions after commit and stream large results ([#150](https://github.com/ethanelliott/tessellation/pull/150))
- **orm:** add decimal and array columns, and check constraints ([#149](https://github.com/ethanelliott/tessellation/pull/149))
- **orm:** filter by related rows and relate tables many to many ([#148](https://github.com/ethanelliott/tessellation/pull/148))
- **orm:** upsert many, ignore conflicts, nest relations and lock rows ([#137](https://github.com/ethanelliott/tessellation/pull/137))
- ⚠️  **orm:** add select, keyset page(), aggregate(), increment() and sql conditions ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **orm:** add testTransaction() to postgres and sqlite, and factory() for test and seed rows ([#123](https://github.com/ethanelliott/tessellation/pull/123))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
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
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))

### 🩹 Fixes

- install the types of the database drivers with postgres and oracle ([#217](https://github.com/ethanelliott/tessellation/pull/217))
- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))
- **postgres:** convert arrays to jsonb with to_jsonb; drop defaults before retyping ([#89](https://github.com/ethanelliott/tessellation/pull/89))

### 🔥 Performance

- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- defineDatabase() for several databases per app  ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 3.0.0-rc.3 (2026-12-26)

### 🩹 Fixes

- install the types of the database drivers with postgres and oracle ([#217](https://github.com/ethanelliott/tessellation/pull/217))

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for postgres to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for postgres to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **orm:** views and materialized views ([#194](https://github.com/ethanelliott/tessellation/pull/194))
- **orm:** filter by values within json columns ([#193](https://github.com/ethanelliott/tessellation/pull/193))
- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- **orm:** find the nearest vectors ([#165](https://github.com/ethanelliott/tessellation/pull/165))
- **orm:** search text columns ([#164](https://github.com/ethanelliott/tessellation/pull/164))
- **postgres:** read from replicas ([#162](https://github.com/ethanelliott/tessellation/pull/162))
- **postgres:** run jobs after other jobs, with their results ([#158](https://github.com/ethanelliott/tessellation/pull/158))
- **postgres:** add job queues in PostgreSQL ([#157](https://github.com/ethanelliott/tessellation/pull/157))
- **orm:** add soft delete and version checks ([#161](https://github.com/ethanelliott/tessellation/pull/161))
- **postgres:** carry topics between instances without Redis ([#156](https://github.com/ethanelliott/tessellation/pull/156))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **orm:** run functions after commit and stream large results ([#150](https://github.com/ethanelliott/tessellation/pull/150))
- **orm:** add decimal and array columns, and check constraints ([#149](https://github.com/ethanelliott/tessellation/pull/149))
- **orm:** filter by related rows and relate tables many to many ([#148](https://github.com/ethanelliott/tessellation/pull/148))
- **orm:** upsert many, ignore conflicts, nest relations and lock rows ([#137](https://github.com/ethanelliott/tessellation/pull/137))
- ⚠️  **orm:** add select, keyset page(), aggregate(), increment() and sql conditions ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **orm:** add testTransaction() to postgres and sqlite, and factory() for test and seed rows ([#123](https://github.com/ethanelliott/tessellation/pull/123))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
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
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))

### 🩹 Fixes

- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))
- **postgres:** convert arrays to jsonb with to_jsonb; drop defaults before retyping ([#89](https://github.com/ethanelliott/tessellation/pull/89))

### 🔥 Performance

- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- defineDatabase() for several databases per app  ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## Before 3.0.0

The packages share one version. Releases before 3.0.0 are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
