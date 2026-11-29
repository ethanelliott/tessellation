# Contributing

## Development

```sh
pnpm install
pnpm nx run-many -t build test lint typecheck
pnpm nx check-packages   # pack, install and run the packages as users get them
pnpm nx lint-openapi example   # lint the example's generated OpenAPI document
pnpm nx serve example
pnpm nx bench http-benchmarks
```

The `bullmq` tests need a Redis server: they use `REDIS_URL` if it is set,
and otherwise start a throwaway `redis:8-alpine` container with Docker. Set
`BULLMQ_TEST_HASHTAGS=true` to run them as Dragonfly needs (CI does both).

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

Scopes are the project names: `core`, `http`, `postgres`, `bullmq`,
`example`, `benchmarks`. Changes only to the example app or the benchmarks never release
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

`@tessellation/core`, `@tessellation/http`, `@tessellation/postgres` and
`@tessellation/bullmq` share one version and are always released together.

To preview the next release, run the Release workflow from the Actions tab
with **dry-run** checked (the default). Locally:

```sh
pnpm nx release --dry-run --skip-publish
```

If a run fails after tagging (for example, while publishing), re-run it:
versioning finds nothing new, and publishing skips what npm already has.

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
   `pnpm publish --access public` (after `pnpm nx build <project>`). Use the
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
Versioning finds nothing new, and publishing skips versions npm already has.

- `403 … OIDC permission denied for this action`: the package's trusted
  publisher does not allow `npm publish` (see **Allowed actions** above).
- `ENEEDAUTH` or another authentication error: the trusted publisher does
  not match the workflow. Its fields are case-sensitive, and the workflow
  filename is `release.yml`, not a path.
- A `0.0.0-stage` version appears instead of the release: the version was
  staged, not published. Approve it under **Staged Packages** in your npm
  account settings, or with `npm stage approve <stage-id>`.
