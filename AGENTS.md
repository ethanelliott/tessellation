# Agent guidelines

## Comments

Write comments only as JSDoc on the public API: what a package exports from
its `src/index.ts`. Nothing else gets a comment: not internal functions,
classes, interfaces or their members, not lines of code, not section headers,
not config files, tests, tools or benchmarks. Make code clear through names
and small functions instead.

The one exception is an `eslint-disable` directive. Lint requires each one to
give its reason after `--`; put the reason there, not in a comment above it.

## Checks

Run these before committing. CI runs the same.

- `bun fmt`: the formatter. Do not use Prettier.
- `bun nx run-many -t lint test build typecheck knip`.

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
