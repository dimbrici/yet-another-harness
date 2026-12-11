# Releasing yeah

Releases are cut by release-please.
Nobody bumps versions or pushes tags by hand.
The workflow needs only its own `GITHUB_TOKEN`; there is no npm account, token or registry step.

## How a release happens

1. Pull requests merge into `main` with Conventional Commit titles.
2. On every push to `main`, `.github/workflows/release.yml` runs release-please.
3. release-please keeps one release PR open, titled like `chore(main): release 0.1.0`.
   It bumps `package.json`, `package-lock.json` and `.release-please-manifest.json`, and writes `CHANGELOG.md`.
4. Merging the release PR makes release-please tag `v<x.y.z>` and create the GitHub Release.
5. The `tarball` job in the same workflow builds, verifies and attaches the tarball.
   It lives in the same workflow because tags pushed with `GITHUB_TOKEN` start no other workflows.

## Version rules

Versions come from the Conventional Commits merged since the last release.
Before 1.0 (`bump-minor-pre-major`):

| Commit | Bump |
| --- | --- |
| `fix` | patch |
| `feat` | minor |
| breaking (`!` or `BREAKING CHANGE:`) | minor |

The first release is 0.1.0 (`initial-version`).
`bootstrap-sha` is `014a702`, the commit on `main` before the packaging PR, so earlier history is ignored.

## Cutting a release

Merge the release PR.
Nothing else is required.

The release PR is opened with `GITHUB_TOKEN`, so `checks.yml` does not run on it.
If branch protection on `main` ever requires status checks, the release PR will need them run another way (a PAT or GitHub App token for release-please), because checks do not run on it.

## What the workflow verifies

The `tarball` job:

1. Checks out the tag.
2. Verifies the tag equals `v` plus the `package.json` version, and that the tagged commit is on `main`.
3. Runs `npm ci` and `npm test`, then checks the tree is clean.
4. Runs `.github/scripts/pack-tarball.sh`, which runs `npm pack` and asserts `dist/yeah.js`, `.yeah-framework.json`, `package.json` and `LICENSE` are in the tarball.
5. Runs `.github/scripts/smoke-install.sh ./yeah.tgz <version>`, which installs the tarball and checks `yeah --version`.
6. Uploads the assets with `gh release upload --clobber`.
7. Smoke-installs again from the release URL, with retries, to confirm the published asset works.

## Assets

| Asset | Purpose |
| --- | --- |
| `yeah.tgz` | Stable name behind the `releases/latest/download/yeah.tgz` URL |
| `dimbrici-yeah-<x.y.z>.tgz` | Versioned copy, named from the package |

## Recovery

If the `tarball` job fails, re-run the failed job.

To rebuild and re-attach the tarball for an existing release, open Actions, choose the `release` workflow and use Run workflow (`workflow_dispatch`).
Run the workflow from `main`; the job refuses dispatches from other branches.
Set the `tag` input to a release tag such as `v1.2.3`; a prerelease suffix such as `v1.2.3-rc.1` is accepted.

A re-run or a dispatch builds the tagged commit, so it cannot help when that commit's own tests fail.
Fix the tests on `main` and cut a patch release instead, with a `Release-As` footer (below) when the fix alone would not start one.

## Forcing or skipping a version

To force a version, put a footer in a commit message:

```text
Release-As: 0.3.0
```

To skip a release, leave the release PR open.
It keeps updating, and nothing ships until it merges.

## PR title rule

A squash merge uses the pull request title as the commit release-please reads.
So titles must be Conventional Commits, for example `feat(yeah): add a verb` or `fix: handle a missing marker`.
The `pr-title` job in `checks.yml` enforces this.

## One-time setup

Enable Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests", or release-please cannot open its PR.
The default workflow token permissions stay read-only.

## Testing the release path

Every pull request runs a `release-dry-run` job in `checks.yml`.
It runs the same two scripts as the release: pack, then a local smoke install.
So the release path is exercised before any release.

To run it locally:

```bash
npm ci && bash .github/scripts/pack-tarball.sh && bash .github/scripts/smoke-install.sh ./yeah.tgz "$(node -p "require('./package.json').version")"
```

## Security notes

- Every action is pinned by commit SHA with a version comment.
- Dependabot bumps the actions and the npm devDependencies weekly.
- Workflows set `permissions: {}` at the top and grant least privilege per job.
- Checkouts use `persist-credentials: false`.
- actionlint and zizmor run as pre-commit hooks, locally and in CI's pre-commit job.

## Moving to the npm registry later

Today only the release workflow and the install lines depend on the tarball distribution.
To publish to npm with trusted publishing:

1. Publish the first version by hand with `npm publish --access public`.
   Trusted publisher configuration needs the package to exist.
2. On npmjs.com, configure the trusted publisher: org `dimbrici`, repository `yet-another-harness`, workflow `release.yml`.
3. In the `tarball` job, add `id-token: write`, set `registry-url` in `setup-node`, and use npm 11.5.1 or newer.
4. After the smoke test, run `npm publish --provenance --access public`.
   `publishConfig.access` is already `public` in `package.json`.
5. Change the install lines to `npm i -g @dimbrici/yeah`.

The GitHub Release tarball can stay alongside the registry package, or be dropped.
