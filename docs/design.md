# Design principles

These are the rules Tessellation is designed by. They explain why its APIs look
the way they do, and they decide what gets in. When a change makes something
shorter but breaks one of them, the change loses.

## A mistake is never silent

A mistake costs the least when the compiler finds it, more when the application
refuses to start, and the most when a user finds it. So each one is caught as
early as it can be, and says what to do:

| When    | For example                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------- |
| Compile | A renamed column, a handler that returns a status its route doesn't declare                    |
| Start   | An unknown setting, a route that needs a signed-in user in an application without sign-in      |
| Request | A `where` whose value turned out `undefined`, a handler with nothing to send where it promised |

The third row matters most. In many ORMs `find({ ownerId: undefined })` drops the
condition and returns everyone's rows. Here it throws, and you say `optional()`
where leaving a condition out is what you mean:

```ts
await db.from(orders).find({
  where: { ownerId: user.id, status: optional(query.status) },
});
```

Some mistakes only show when a handler runs. Where the framework can look ahead, it
does: `inject(Cache)` without `provideCache()` is
[reported once the application has started](../packages/core#missing-providers), with
the line that needs it, and not by the first user who gets there.

An error message names the thing, says what is wrong with it and what to do next.
`No provider for config section "cache"` alone would be a riddle. `Add
provideCache() to providers` is an answer.

## The short way is the right way

People copy the shortest code that works. If the careful version is longer, the
careless one ships. So the short version has to be the careful one:

```ts
r.get('/:id', {
  params: paramsSchema(notes, ['id']),
  response: Note,
  handler: ({ params }) => inject(Database).from(notes).get(params),
});
```

That answers 404 for a note that isn't there, 400 for an id that can't be one, and
sends only the columns that `Note` lists. None of it needs an `if`.

The same goes for defaults. Cookies are `HttpOnly`, retries leave a `POST` alone,
secrets are hidden in logs, and shutdown waits for running requests. You turn
these off, not on.

## Say it once

A fact that is written twice will differ one day. What you wrote already is where
the rest comes from:

- A table gives its rows, queries, migrations, and the schemas of the routes that
  read and write it.
- A route gives its handler's types, its OpenAPI document and its client.
- A setting gives its validation, its type and its default.

There is one exception, on purpose. `rowSchema(users, ['id', 'name'])` makes you
list the columns, although the table knows them all. What leaves your server is a
decision, and a new `passwordHash` column must not make it for you.

## One idea, one shape

You should be able to guess an API from the ones you know:

- `defineX()` names something, `provideX()` turns it on, `inject(X)` uses it.
- Settings in code are defaults, and configuration overrides all of them.
- Times are `'30s'` and sizes are `'64kb'`, everywhere.
- What isn't there is `undefined`. `null` is a value that somebody stored.
- Work that starts returns what stops it.
- A method that is about one row takes its key first. One that is about many takes
  options.

When two APIs do the same thing in two ways, one of them is a bug.

## Plain TypeScript

Services are classes and everything else is functions and values. There are no
decorators, no code generation at build time, and no file names that mean
something. Node.js runs your source as it is.

You can follow a call with "go to definition" and get to the code that runs. An
application is a list that you can read from top to bottom:

```ts
export const app = defineApplication({
  name: 'notes',
  providers: [
    provideObservability(),
    provideDatabase({ tables: [notes] }),
    provideRoutes(noteRoutes),
    provideHttp({ prefix: '/api' }),
  ],
});
```

`inject()` is the one piece of magic. It finds the current injector without being
passed one, so that services need no constructor that lists their dependencies.
It is worth it because it replaces so much, and it works the same in every handler,
hook and job.

## Start with one process and one database

A new application should not need a message broker, a cache and a scheduler.
Queues, locks, schedules and topics run in your process or in the database you have.
Adding Redis or more instances later is a change of configuration, not of code.

It also makes promises possible that separate services can't keep: a job added in a
transaction exists only if the transaction commits.

## Always a way out

Every layer lets you go below it. A `where` takes `sql`, a migration is a file you
can edit, a schema can come from any library that follows Standard Schema, and a
handler can return a stream or raw bytes. You shouldn't have to leave the framework
to do the one thing it didn't think of.

## What this costs

- **It is opinionated.** There is one way to write a route. If you like another
  one better, that will annoy you.
- **It is strict.** Code that worked by accident stops working, sometimes in an
  upgrade.
- **It needs a new Node.js.** The framework uses what the platform has rather than
  packages that imitate it.
- **`inject()` needs a context.** A callback that something else calls, such as a
  timer in a module, has none, and you have to give it one.

## Judging a new API

Before something is added, it has to answer these:

1. What does the shortest use look like, and is that use correct?
2. What happens when it is used wrongly, and who finds out?
3. What does the reader have to know that the code doesn't say?
4. Does something here already do this, or nearly?
5. Can it be left out? A recipe in the [cookbook](cookbook.md) is easier to change
   than an API.
