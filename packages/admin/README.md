# @tessellation/admin

An admin site made from your tables: search, add, change and delete their rows in
the browser, without writing a page. Needs Node.js 26 or later.

```sh
pnpm add @tessellation/core @tessellation/http @tessellation/orm @tessellation/postgres @tessellation/admin
```

```ts
import { adminRoutes, adminTable } from '@tessellation/admin';

provideRoutes(
  adminRoutes('/admin', {
    tables: [
      orders,
      adminTable(customers, {
        list: ['name', 'email', 'createdAt'],
        readOnly: ['email'],
      }),
    ],
    database: () => inject(Database),
    middleware: [requireRoles('admin')],
  }),
);
```

It works with `@tessellation/postgres`, `@tessellation/sqlite` and
`@tessellation/oracle`. The pages are plain HTML with a strict content security
policy: no scripts and no build step.

## What it shows

- **Lists** with a search, filters for `oneOf()` and `boolean()` columns, sorting
  and 50 rows to a page. The search looks in text columns, and finds a row by its
  key. It can use `%` for any text.
- **Rows** as a form, with an input for each kind of column. A column that a
  `one()` relation follows becomes a list of the other table's rows, up to 200,
  and links to them. `many()` relations link to the list of related rows. For
  these, both tables have to be on the site.
- **Rules** of the database. A duplicate, a failed `check()` or a missing
  reference is explained on the form.
- **Deleted rows** of a table with `deletedAt()`, which can be restored.

Columns the ORM keeps itself, such as `id()`, `version()` and `updatedAt()`, can be
seen and not changed. So can `bytes()`, `vector()` and `mapped()` ones. Of
`encrypted()` columns it says only whether they have a value.

Columns whose name contains `password`, `secret`, `token`, `hash`, `recovery` or
`apiKey` are not shown at all. Add others with `hide`, or name one in `show` if it
is harmless.

## Who may use it

`middleware` is required, since the site shows and changes everything in its
tables. Use `requireRoles()` or `authorize()` from `@tessellation/http`. For
different people to see different tables, make two sites.

`signInPage: '/sign-in'` sends browsers there when nobody is signed in, with the
page they asked for in `?next=`. Check that it is a path of your own before
redirecting to it. Without `signInPage` they get a 401.

Forms sent from other sites are refused, as with `csrf()`.

## Changes

Two people can work on the same row. Only the columns someone changed are
written, and if another person changed one of those in the meantime, the form
says so instead of overwriting it.

Each change goes to the [`audit()`](../core#audit-log) log, in the same
transaction: `admin.created`, `admin.updated` with the names of the columns,
`admin.deleted`, `admin.restored`, and `admin.action`.

Changes go straight to the tables, past your services. `beforeSave` checks or
adjusts them, and `afterCommit()` works in it:

```ts
adminTable(products, {
  beforeSave: async (values, product) => {
    if (values.price !== undefined && product?.status === 'sold') {
      throw unprocessable('The price of a sold product is final.');
    }
    await inject(Database).afterCommit(() => inject(Catalogue).refresh());
    return values;
  },
});
```

## Actions

`actions` are buttons on the page of a row, for what is more than a change of
columns:

```ts
adminTable(orders, {
  title: ({ number }) => `Order ${number}`,
  delete: false,
  actions: {
    'Send again': ({ id }) => inject(Orders).send(id),
    Refund: ({ id }) => inject(Orders).refund(id),
  },
});
```

An `HttpError` they throw, such as `conflict('It was refunded already.')`, is shown
on the page.

## Options of a table

| Option       | What it does                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `label`      | What to call the table                                                                                   |
| `title`      | What to call a row. Defaults to its `name`, `title`, `label`, `email`, `subject` or `slug`, then its key |
| `list`       | The columns of the list. Defaults to the first eight                                                     |
| `search`     | The columns the search looks in. Defaults to those with text                                             |
| `hide`       | Columns never to show                                                                                    |
| `show`       | Columns to show although their name sounds secret                                                        |
| `readOnly`   | Columns that can't be changed, or `true` for the whole table                                             |
| `create`     | `false` for no new rows                                                                                  |
| `delete`     | `false` to delete none                                                                                   |
| `beforeSave` | Checks or changes what is about to be written                                                            |
| `actions`    | Buttons on the page of a row                                                                             |

A search reads the whole table when no index helps it. On large tables, set
`search` to a few columns, with an index that suits `ilike`.
