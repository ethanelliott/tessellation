# Upgrading from 3 to 4

Version 4 is about mistakes that version 3 let pass, and about code that every
application had to repeat. [Design principles](design.md) has the reasons.

TypeScript finds most of what has to change. Start with what it can't find, then
upgrade all `@tessellation/*` packages together, fix what `tsc` reports, and run
your tests. Your data and your migrations need no change.

## In an Nx workspace

`nx migrate` updates all `@tessellation/*` packages of the root `package.json`
together, and rewrites the changes below that it can:

```sh
nx migrate @tessellation/core@latest
npm install
nx migrate --run-migrations
```

| Migration                   | Rewrites                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `4.0.0-add-uwebsockets`     | Adds uWebSockets.js to each `package.json` that has `@tessellation/http`                                                      |
| `4.0.0-find-one-conditions` | `findOne({ where, with })` to `findOne(where, { with })`                                                                      |
| `4.0.0-grouped-relations`   | The `relations()` calls of a file to one, which names its tables. Comments move with their table                              |
| `4.0.0-optional-inject`     | `inject(X, { optional: true })` to `inject(X, { optional: true }) ?? null`, where the code could tell `null` from `undefined` |

Then run your formatter, and `tessellation db check`, which should find nothing to
generate. A bare table that only `relations()` used can move into it by hand.

They leave alone what they can't be sure of, and TypeScript reports most of that:

- `findOne()` on something that the file doesn't show to come from `db.from(table)`,
  or to be a `Repository` of `@tessellation/orm`. Other ORMs have a `findOne()` that
  looks the same.
- `findOne()` with options that are spread, or that a variable keeps together with
  others.
- uWebSockets.js in a workspace that overrides it. Remove an override that was there to
  leave it out: npm refuses one for a package that the application adds itself.
- The relations of a file where one of them isn't a plain `const`, or where a table is
  used before the last of them.

No migration finds an [`undefined` in a `where`](#undefined-in-a-where), since that
shows only when the query runs. The migrations need `typescript` 5.8 to 6 in the root
of the workspace; with TypeScript 7, add `@typescript/typescript6` beside it.

## Changes that TypeScript doesn't report

| Change                                                                                                                                           | What to do                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| A `where` with an `undefined` value throws, also next to other conditions                                                                        | [`optional()`](#undefined-in-a-where) where it may be missing      |
| `inject()` and `app.get()` with `{ optional: true }` return `undefined`, not `null`                                                              | Compare with `undefined`, or use `??`. The migration keeps `null`  |
| `CursorError` answers 400 and `StaleRowError` 409 without a mapper                                                                               | Remove yours, unless it says something else                        |
| An application with `authenticated()` or `requireRoles()` needs `provideAuth()` to start                                                         | Add it, or remove the middleware: it answered 401 to everyone      |
| `getOrSet()` of `Cache` returns a copy the first time too, where a `Date` is a string                                                            | Read it with `new Date()`, as cached values needed already         |
| An application with `cached()` needs `provideCache()` to start                                                                                   | Add it: without it nothing was cached                              |
| A handler that returns a `Map`, a `Set` or a `Response` is a 500, and no longer `{}`. Inside an object they are found with `http.checkResponses` | Return plain data, `reply()`, `stream()` or `forward()`            |
| `exists({})` and `findOne({})` take any row                                                                                                      | Nothing: conditions that all went missing are still refused        |
| In `createTestApplication()`, a body that doesn't fit its `response` schema is a 500                                                             | Fix the handler or the schema, or set `http.checkResponses: false` |
| The OpenAPI document's title is the application's name                                                                                           | Set `http.docs.title` for another one                              |
| `@tessellation/http` no longer installs uWebSockets.js, and uses `node:http` without it                                                          | On Node.js, [add it](../packages/http#the-faster-server)           |
| The application warns about [missing providers](../packages/core#missing-providers) once it has started, and `tessellation doctor` fails on them | Add the provider, or inject with `{ optional: true }`              |
| Health probes answer before every start hook, wherever `provideHealthServer()` is listed                                                         | Nothing                                                            |

### Undefined in a where

Version 3 left out a condition whose value was `undefined` when there were others,
and threw when there were none. So a missing `ownerId` could show the rows of
everyone. Now it always throws, and names the condition.

To leave it out on purpose, say so:

```ts
// 3
where: {
  ...(q === undefined ? {} : { name: ilike(`%${q}%`) }),
  ...(minServings === undefined ? {} : { servings: gte(minServings) }),
}

// 4
where: {
  name: optional(q, includes),
  servings: optional(minServings, gte),
}
```

`includes()` takes `%` and `_` for what they are, unlike `ilike()`.

## Changes that TypeScript reports

### Reading one row

`findOne()` takes its conditions first, as `exists()`, `count()`, `update()` and
`delete()` do:

```ts
await db.from(notes).findOne({ where: { slug }, with: { author: true } }); // 3
await db.from(notes).findOne({ slug }, { with: { author: true } }); // 4
```

When a row that isn't there is an error, `get()` is shorter. It throws a
`RowNotFoundError`, which is answered with a 404:

```ts
// 3
const note = await db.from(notes).findOne({ where: { id } });
if (note === undefined) {
  throw notFound('No such note.');
}

// 4
const note = await db.from(notes).get({ id }, { missing: 'No such note.' });
```

`updateOne()` and `deleteOne()` do the same for writes.

### Relations

`relations()` takes a group of tables and declares all of their relations together,
naming tables instead of passing them. There is no bare table beside the one you
export, no order to declare them in, and relations can go both ways:

```ts
// 3
const postTable = table('posts', { id: id(), authorId: integer() });
export const users = relations(userTable, (r) => ({
  posts: r.many(postTable, 'authorId'),
}));
export const posts = relations(postTable, (r) => ({
  author: r.one(users, 'authorId'),
}));

// 4
export const { users, posts } = relations(
  {
    users: table('users', { id: id(), name: text() }),
    posts: table('posts', { id: id(), authorId: integer() }),
  },
  {
    users: (r) => ({ posts: r.many('posts', 'authorId') }),
    posts: (r) => ({ author: r.one('users', 'authorId') }),
  },
);
```

The schema stays the same, so `tessellation db check` should find nothing to
generate afterwards.

### What was kept as JSON

A job's `data`, the results of `step()` and `waitFor()`, and what `getOrSet()`
returns are typed as what they are once they were JSON. A `Date` in them was always a
string by then, though its type said otherwise. `Json<T>` is that type, if you need to
name it.

### Handlers that return nothing

A handler whose route declares a `response` can't return `undefined`. In version 3
that was a 204, so a row that wasn't found looked like a success. Throw
`notFound()`, or return `noContent()` if you mean it.

## What you can remove

None of this has to change, but it is why the version exists.

- **`created()`**, where all it does is set the status. A value gets the only 2xx
  status its route declares:

  ```ts
  response: { 201: Note },
  handler: async ({ body }) => created(await inject(Notes).add(body)), // 3
  handler: ({ body }) => inject(Notes).add(body), // 4
  ```

- **`noContent()`** after a delete. A handler that returns nothing, on a route
  without a `response`, answers 204.
- **Schemas that repeat a table.** [`@tessellation/orm/zod`](../packages/orm#schemas-for-routes)
  makes them from it.
- **`appProviders()`.** [`defineApplication()`](../packages/core#lifecycle) describes
  the application as a value, for `main.ts` and for tests:

  ```ts
  export const app = defineApplication({ name: 'notes', providers: [...] });

  await bootstrapApplication(app);
  await createTestApplication({ ...app, config });
  ```

- **`provideHealthServer()`, `provideMetrics()` and `provideTracing()`**, if you list
  all three: `provideObservability()` is all of them.
- **`tessellation-postgres`** and the others. `tessellation db generate add_tags`
  finds the database, reads `src/schema.ts`, and loads `.env` and the `dev`
  profile as `tessellation dev` does. The old commands still work.
