# Contributing

## Development

```sh
pnpm install
pnpm nx run-many -t build test lint typecheck
pnpm nx check-packages   # pack, install and run the packages as users get them
pnpm nx serve example
pnpm nx bench http-benchmarks
```

## Pull requests and commit messages

Pull requests are squash-merged, and the pull request title becomes the commit
message on `main`. Releases are worked out from those messages, so the title
must be a [conventional commit](https://www.conventionalcommits.org/) (a check
enforces it):

```
<type>(<scope>): <description>
```

| Type                                                                                       | Release                        |
| ------------------------------------------------------------------------------------------ | ------------------------------ |
| `feat`                                                                                     | minor (2.1.0 → 2.2.0)          |
| `fix`, `perf`                                                                              | patch (2.1.0 → 2.1.1)          |
| `!` after the type or scope, or a `BREAKING CHANGE:` footer                                | major (2.1.0 → 3.0.0)          |
| `refactor`, `docs`, `build`, `types`, `chore`, `examples`, `test`, `style`, `ci`, `revert` | none, and not in the changelog |

Scopes are the project names: `core`, `http`, `postgres`, `example`,
`benchmarks`. Changes only to the example app or the benchmarks never release
anything and are left out of the changelog, whatever their type.

## Releases

Releases are automatic. Every push to `main` runs the
[Release workflow](.github/workflows/release.yml), which:

1. Runs every lint, test, build and typecheck target, then `check-packages`.
2. Reads the commits since the last `v*` tag. If any of them is a `feat`, `fix`,
   `perf` or breaking change touching a published package, it bumps the
   version, prepends an entry to [CHANGELOG.md](CHANGELOG.md), commits
   `chore(release): publish x.y.z`, tags `vx.y.z`, pushes, and creates a
   GitHub release.
3. Publishes each package version that is not on npm yet, with provenance.

`@tessellation/core`, `@tessellation/http` and `@tessellation/postgres` share
one version and are always released together.

To preview the next release, run the Release workflow from the Actions tab
with **dry-run** checked (the default). Locally:

```sh
pnpm nx release --dry-run --skip-publish
```

If a run fails after tagging (for example, while publishing), re-run it:
versioning finds nothing new, and publishing skips what npm already has.

### Setting up npm publishing

The workflow publishes with
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC), so no
npm token is stored in GitHub. npm only lets you set that up for a package that
already exists, so the first release of a new package needs a token:

1. On npmjs.com, create a granular access token with read and write access to
   the `@tessellation` scope and a short expiry, then save it as the
   repository's `NPM_TOKEN` secret:
   `gh secret set NPM_TOKEN --repo ethanelliott/tessellation`.
2. Let the release run (or re-run it).
3. For each package on npmjs.com, open **Settings → Trusted publishing**
   and add GitHub Actions with owner `ethanelliott`, repository `tessellation`
   and workflow `release.yml`. Then, under **Publishing access**, require
   two-factor authentication and disallow tokens.
4. Delete the secret (`gh secret delete NPM_TOKEN`) and revoke the token.

Repeat this for any new package added to `release.projects` in `nx.json`.
