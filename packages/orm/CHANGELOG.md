## 4.4.1 (2026-12-31)

This was a version bump only for orm to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **orm:** stop waiting for the migration lock on a signal ([#388](https://github.com/ethanelliott/tessellation/pull/388))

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

This was a version bump only for orm to align it with other projects, there were no code changes.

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

- **sqlite:** keep hand-written rules when a table is rebuilt ([#310](https://github.com/ethanelliott/tessellation/pull/310))
- **orm:** refuse conditions that have no value ([#301](https://github.com/ethanelliott/tessellation/pull/301))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **postgres:** write the first migration from an existing database ([#289](https://github.com/ethanelliott/tessellation/pull/289))
- **orm:** list migrations for compiled programs, and notice missing ones ([#288](https://github.com/ethanelliott/tessellation/pull/288))
- **core:** list and undo migrations from the application ([#286](https://github.com/ethanelliott/tessellation/pull/286))
- **orm:** let relations say in what order their rows come ([#282](https://github.com/ethanelliott/tessellation/pull/282))

### 🩹 Fixes

- **orm:** refuse to find one row when the where names none ([#300](https://github.com/ethanelliott/tessellation/pull/300))
- **orm:** limit how many words a search looks for ([#273](https://github.com/ethanelliott/tessellation/pull/273))

## 3.1.1 (2026-12-26)

### 🩹 Fixes

- **orm:** read a long decimal in linear time ([#269](https://github.com/ethanelliott/tessellation/pull/269))
- **oracle:** say in generated migrations that times are taken for UTC ([#252](https://github.com/ethanelliott/tessellation/pull/252))

## 3.1.0 (2026-12-26)

### 🚀 Features

- **orm:** adopt an existing database, with defaults in SQL ([#247](https://github.com/ethanelliott/tessellation/pull/247))
- **cli:** look for mistakes before production with doctor ([#235](https://github.com/ethanelliott/tessellation/pull/235))
- **orm:** take migrations given in code ([#244](https://github.com/ethanelliott/tessellation/pull/244))

### 🩹 Fixes

- **orm:** take updatedAt() and deletedAt() from the database's clock ([#243](https://github.com/ethanelliott/tessellation/pull/243))
- **postgres:** convert timestamps without a zone as UTC in generated migrations ([#240](https://github.com/ethanelliott/tessellation/pull/240))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))
- **admin:** add @tessellation/admin, an admin site made from tables ([#204](https://github.com/ethanelliott/tessellation/pull/204))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **accounts:** add @tessellation/accounts for users and their passwords ([#188](https://github.com/ethanelliott/tessellation/pull/188))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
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
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **db:** one() expects at most one row; first() takes the first ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- ⚠️  **orm:** keep the ORM's public index to what applications use ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))

### 🩹 Fixes

- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))
- **orm:** refuse updates and deletes whose nested conditions name no rows ([#109](https://github.com/ethanelliott/tessellation/pull/109))

### 🔥 Performance

- **sqlite:** plan a query once, not each time it runs ([#205](https://github.com/ethanelliott/tessellation/pull/205))
- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for orm to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for orm to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for orm to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))
- **admin:** add @tessellation/admin, an admin site made from tables ([#204](https://github.com/ethanelliott/tessellation/pull/204))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **accounts:** add @tessellation/accounts for users and their passwords ([#188](https://github.com/ethanelliott/tessellation/pull/188))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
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
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **db:** one() expects at most one row; first() takes the first ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- ⚠️  **orm:** keep the ORM's public index to what applications use ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))

### 🩹 Fixes

- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))
- **orm:** refuse updates and deletes whose nested conditions name no rows ([#109](https://github.com/ethanelliott/tessellation/pull/109))

### 🔥 Performance

- **sqlite:** plan a query once, not each time it runs ([#205](https://github.com/ethanelliott/tessellation/pull/205))
- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))

### ⚠️  Breaking Changes

- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))

## Before 3.0.0

The packages share one version. `@tessellation/orm` was not released before
3.0.0; releases of the other packages before then are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
