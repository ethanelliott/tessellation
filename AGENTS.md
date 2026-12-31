# Agent guidelines

## Comments

Write comments only as JSDoc on the public API: what a package exports from
the entry points in its `package.json`, such as `src/index.ts` and
`src/testing.ts`. Nothing else gets a comment: not internal functions,
classes, interfaces or their members, not lines of code, not section headers,
not config files, tests, tools or benchmarks. Make code clear through names
and small functions instead.

Members that users see through an export count as public, although what declares
them isn't exported: those of a base interface, and the settings of a config
section. `docs/config-reference.md` is made from the JSDoc of the settings. After
changing one, run `bun nx config-reference`.

Two directives are the exceptions:

- `eslint-disable`. Lint requires each one to give its reason after `--`; put the
  reason there, not in a comment above it.
- `@ts-expect-error` in a test of types, followed by what the compiler refuses.

## Checks

Run these before committing. CI runs them too.

- `bun fmt`: the formatter. Do not use Prettier.
- `bun nx run-many -t lint lint-openapi test build typecheck knip`.
- `bun nx check-packages`, after changing a `package.json` or an entry point.

Building `docs` fails on a link that leads nowhere, and on a `##` section of a long
README that is missing from `apps/docs/src/contents.mts`.

Lint is strict. Fix what it reports; don't add a disable unless there is no
other way.

## Breaking changes

Applications in Nx workspaces upgrade with `nx migrate`. Give a breaking change
a migration when code can be rewritten for it without guessing. The migrations
of all packages live in `packages/core`:

1. Add a codemod to `src/migrations/v<major>/`, built with `codemod()`. Test it
   in `src/migrations/migrations.spec.ts`.
2. Add it to `migrations.json`. Its `version` is the release that breaks, with
   `-0` at the end, such as `4.0.0-0`, so that prereleases run it too.

A migration must leave code alone that it does not understand. List what is left
to do by hand in the upgrade guide.

A new package needs `nx-migrations` in its `package.json`, and a place in the
`packageGroup` of `packages/core/package.json`. `bun nx check-packages` checks
both.
