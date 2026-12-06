# Contributing

## Development

```sh
bun install
bun nx run-many -t build test lint typecheck
bun nx check-packages   # pack, install and run the packages as users get them
bun nx lint-openapi example   # lint the example's generated OpenAPI document
bun nx serve example
bun nx bench http-benchmarks
bun fmt                  # format (config in bunfig.toml; CI runs bun fmt --check)
```

[bun](https://bun.sh) (the version in `package.json`'s `packageManager`)
installs the dependencies, starts Nx (`bun nx`) and formats (`bun fmt`, with
Prettier's style); Node 26 runs Nx itself, the tests and the tools. bun runs
the install scripts of `trustedDependencies` in `package.json` only, and
`bunfig.toml` keeps pnpm's strict layout: a package sees only the dependencies
it declares.

The `bullmq` tests need a Redis server: they use `REDIS_URL` if it is set,
and otherwise start a throwaway `redis:8-alpine` container with Docker. Set
`BULLMQ_TEST_HASHTAGS=true` to run them as Dragonfly needs (CI does both).

## Pull requests and commit messages

Pull requests are squash-merged, and the pull request title becomes the commit
message on `main`. Release versions and changelogs are worked out from those
messages, so the title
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

The release this table gives can be overridden when releasing (see below).

Scopes are the project names: `core`, `http`, `postgres`, `bullmq`,
`example`, `benchmarks`. Changes only to the example app or the benchmarks never release
anything and are left out of the changelog, whatever their type.

## Releases

Merging to `main` releases nothing. Releases are started by hand, whenever
`main` holds something worth shipping, with [Nx Release](https://nx.dev/features/manage-releases)
(configured under `release` in [nx.json](nx.json)).

### What is waiting

Each CI run on `main` shows the next release in its job summary: the version
the commits lead to and its changelog entry. Locally:

```sh
bun nx release-preview
```

### Releasing

Run the [Release workflow](.github/workflows/release.yml) from the Actions tab
(**Run workflow**), or:

```sh
gh workflow run release.yml -f dry-run=false            # version from the commits
gh workflow run release.yml -f dry-run=false -f bump=major
gh workflow run release.yml -f dry-run=false -f bump=preminor -f preid=beta
```

Leave **dry-run** checked (the default) to see the version and changelog
without releasing. The workflow:

1. Runs every lint, test, build and typecheck target, then `check-packages`.
2. Works out the version. With **bump** `auto` (the default), it comes from the
   commits since the last `v*` tag, per the table above. Any other **bump**
   overrides it: use `major` for a breaking change whose commit was not marked
   as one, or a `pre*` bump for a prerelease such as `2.5.0-beta.0` (**preid**
   names it; `prerelease` moves to `-beta.1`). To finish a prerelease, release
   it with the bump it was heading for: `minor` turns `2.5.0-beta.1` into
   `2.5.0`.
3. Writes the version into each package, prepends an entry to the workspace
   [CHANGELOG.md](CHANGELOG.md) and to each package's `CHANGELOG.md` (which
   ships in its npm package and lists only changes to that package), commits
   `chore(release): publish x.y.z`, tags `vx.y.z`, pushes, and creates a
   GitHub release (marked as a prerelease for prerelease versions).
4. Publishes each package version that is not on npm yet, with provenance:
   prereleases under the `next` dist-tag, so `npm install` keeps picking the
   latest stable version, and everything else under `latest`.

`@tessellation/core`, `@tessellation/http`, `@tessellation/postgres` and
`@tessellation/bullmq` share one version and are always released together.

With **bump** `auto` and nothing releasable since the last tag, the run
releases nothing. If `main` moves on while it runs, it stops before tagging:
run it again.

### npm publishing

The workflow publishes with
[trusted publishing](https://docs.npmjs.com/trusted-publishers): each package
on npmjs.com trusts `release.yml` in this repository, and the job exchanges its
GitHub OIDC token for a short-lived publish token. No npm token is stored in
GitHub, and every version gets a provenance attestation. Each package's
publishing access is "Require two-factor authentication and disallow tokens",
so nothing else can publish it without 2FA.

Trusted publishing can only be set up for a package that already exists on
npm. To add a new package to `release.projects` in `nx.json`:

1. Publish its first version yourself, with 2FA, from the package directory:
   `bun publish --access public` (after `bun nx build <project>`). Use the
   version the other packages are on, so the release group stays in step.
2. On the package's page on npmjs.com, open **Settings → Trusted Publisher**,
   choose **GitHub Actions** and enter user `ethanelliott`, repository
   `tessellation`, workflow filename `release.yml` and no environment. Under
   **Allowed actions**, tick **`npm publish`**: new trusted publishers only
   allow `npm stage publish` by default, which would leave each release
   waiting for manual approval.
3. Under **Publishing access**, choose "Require two-factor authentication and
   disallow tokens". This does not affect trusted publishing.
4. Release within 2 days: npm expires a new trusted publisher that has not
   published successfully by then.

Avoid npm access tokens for publishing: a granular token publishes directly
only if it was created with "Bypass two-factor authentication" checked, a
"stage only" token stages versions for approval instead of publishing them,
and npm is removing direct publishing with granular tokens in January 2027.

### When a release fails

Fix the cause, then re-run the failed job (`gh run rerun <run-id> --failed`).
If it failed after tagging (for example, while publishing), versioning finds
nothing new, and publishing skips versions npm already has.

- `403 … OIDC permission denied for this action`: the package's trusted
  publisher does not allow `npm publish` (see **Allowed actions** above).
- `ENEEDAUTH` or another authentication error: the trusted publisher does
  not match the workflow. Its fields are case-sensitive, and the workflow
  filename is `release.yml`, not a path.
- A `0.0.0-stage` version appears instead of the release: the version was
  staged, not published. Approve it under **Staged Packages** in your npm
  account settings, or with `npm stage approve <stage-id>`.
