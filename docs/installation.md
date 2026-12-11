# Installing yeah

`yeah` is the CLI that installs the framework's owned files into a repository (`init`, `check`, `diff`) and updates itself (`upgrade`).
Its package name is `@dimbrici/yeah`, and it ships as a tarball attached to each GitHub Release.
It is not on the npm registry.
For how a release is made, see [releasing.md](releasing.md).

## Install

Install the latest release:

```bash
npm i -g https://github.com/dimbrici/yet-another-harness/releases/latest/download/yeah.tgz
```

Install a specific release:

```bash
npm i -g https://github.com/dimbrici/yet-another-harness/releases/download/v<x.y.z>/yeah.tgz
```

Run once without installing:

```bash
npx -y https://github.com/dimbrici/yet-another-harness/releases/latest/download/yeah.tgz <verb>
```

## Verify

```bash
yeah --version
```

The output is `<version> (<shortSha>)`: the package version and the commit the framework payload was built from.

## Upgrade and uninstall

Upgrade a globally installed `yeah` to the latest release:

```bash
yeah upgrade
```

Other upgrade options:

- Preview without installing: `yeah upgrade --dry-run`
- Install a specific release: `yeah upgrade --to v<x.y.z>` (or `--to <x.y.z>`)
- Reinstall the current version: `yeah upgrade --force`

`yeah upgrade` checks the latest GitHub Release redirect, delegates the in-place install to `npm i -g` in the prefix where `yeah` is installed, and verifies the resulting version.
Upgrading the CLI updates the global package and its bundled framework payload; to update a repository's `.planning/orch/` files, run `yeah diff` and `yeah init` inside that repository.
If you are upgrading from a release before `yeah upgrade` existed (or from a broken install), rerun the `npm i -g` install command above.

Uninstall with:

```bash
npm rm -g @dimbrici/yeah
```

## Requirements

- `yeah` needs `node >= 22`; `init`, `check` and `diff` exit 3 (`prerequisite`) on an older runtime and name the upgrade.
- npm, to install the tarball.
- No git binary and no checkout for `init`, `check` and `diff`.

## Framework resolution

The installed package carries three things: `dist/yeah.js` (an esbuild bundle of the CLI), the `framework/` payload, and `.yeah-framework.json`.
The marker holds `{schemaVersion, sha, shortSha}` and names the commit the package was built from.
So an installed `yeah` resolves the same shas a checkout does.

The framework root is chosen in this order:

1. An explicit `--framework <path>` flag.
2. The `$YEAH_FRAMEWORK` environment variable.
3. The installed package itself.

## Running from a checkout

From a clone of the repository, run the source directly:

```bash
node tools/yeah/cli.ts <verb>
```

This needs Node 23.6 or newer, or Node 22.18 or newer, which strips types by default.
A checkout has no marker file, so shas come from git history.

## Why git installs are unsupported

`npm i -g github:dimbrici/yet-another-harness` does not work.
npm skips `prepack` for git dependencies, so the bundle and the marker are never built.
Adding a `prepare` script does not fix it: global git installs then fail with `esbuild: command not found`.
Use the release tarball instead.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Exit code 3, `prerequisite` from `init`, `check` or `diff` | Node older than 22 | Upgrade Node |
| `yeah: command not found` after install | npm's global bin directory is not on `PATH` | Run `npm prefix -g` and add its `bin` directory to `PATH` |
| `EEXIST` on install | Another package already owns the `yeah` bin | Run `npm rm -g` on the other package, then install again |
| `404` on `releases/download/v<x.y.z>` | That release has no tarball attached | Check the release page; see recovery in [releasing.md](releasing.md) |

## Renaming the harness

This section is an advisory plan only.
Nothing is renamed yet, and no file in the repository changes because of it.

### Decide the scope first

| Scope | Renames | Keeps |
| --- | --- | --- |
| (a) | The harness and the GitHub repository | Package `@dimbrici/yeah` and CLI `yeah` |
| (b) | (a), plus the package name | CLI `yeah` |
| (c) | (b), plus the CLI bin name | Nothing user-facing |

### Inventory

| Place | (a) | (b) | (c) |
| --- | --- | --- | --- |
| GitHub repository name | change | change | change |
| `package.json` `repository`, `homepage`, `bugs` | change | change | change |
| `package.json` `name` | keep | change | change |
| `package-lock.json` (carries the package name twice; regenerate with `npm install` after renaming the package) | keep | change | change |
| `PACKAGE_NAME` in `tools/yeah/cli.ts` | keep | change | change |
| `bin` name `yeah` in `package.json` | keep | keep | change |
| Stable asset `yeah.tgz`: `STABLE_NAME` in `.github/scripts/pack-tarball.sh`, `STABLE_ASSET_NAME` in `tools/yeah/upgrade.ts`, used literally in `.github/workflows/release.yml` and `.github/actions/pack-and-smoke/action.yml`; changes only if you decide to rename the CLI asset, and then edit those four files and every install URL | optional | optional | optional |
| Versioned asset `dimbrici-yeah-<v>.tgz`, named from the package name by npm | keep | change | change |
| `package-name` in `release-please-config.json` | keep | change | change |
| Install URLs in `README.md` and `docs/*` | change | change | change |
| `@dimbrici/yeah` mentions in `README.md` (install section and placement table) and `docs/*` | keep | change | change |
| User-visible strings in `tools/yeah/repo.ts` (installed-copy note and install guidance) | change | change | change |
| URL assertions in `tools/yeah/test/node-floor.test.ts`, `tools/yeah/test/pack.test.ts`, and `tools/yeah/test/upgrade.test.ts` | change | change | change |
| Name assertions in `tools/yeah/test/package-manifest.test.ts`, `tools/yeah/test/package-root.test.ts`, and `tools/yeah/test/upgrade.test.ts` | keep | change | change |
| Marker file `.yeah-framework.json` | optional | optional | optional |
| Env var `YEAH_FRAMEWORK` (read in `tools/yeah/cli.ts` `defaultFramework`; also asserted in `tools/yeah/test/package-root.test.ts`) | optional | optional | change |
| Consumer path `.planning/orch/` | keep | keep | keep |

Notes on the table:

- `packageRoot()` in `tools/yeah/cli.ts` finds the package by `PACKAGE_NAME`.
  It must change in the same commit as `package.json` `name`, or an installed CLI cannot find its own framework payload.
- The stable asset name is hardcoded as `STABLE_NAME` in `.github/scripts/pack-tarball.sh` and used literally in `release.yml` and the `pack-and-smoke` action; it does not derive from the package name.
  The versioned `dimbrici-yeah-<v>.tgz` is derived from the package name by npm.
- GitHub redirects the old repository URL after a rename; verify release download links still resolve and do not rely on the redirect long-term.
  Update every URL regardless.

### Order of operations

1. Rename the repository on GitHub.
2. Land one pull request with every code and documentation change from the inventory.
   Title it `feat!:` if the package or the bin changes.
   Before 1.0, release-please turns that into a minor bump.
3. Keep compatibility for at least one minor release.
   Keep reading the old marker name, accept the old env var as a fallback, and optionally ship `yeah` as a second bin alias.
4. Tell users with a renamed package to run `npm rm -g @dimbrici/yeah` before installing the new one.
   Two packages claiming the same bin fail with `EEXIST`.
5. If the move to the npm registry happens at the same time, publish directly under the new name.
   If the old name was never published to the registry, there is nothing to deprecate.

### Verification checklist

- [ ] `npm ci && npm test` passes.
- [ ] The `release-dry-run` job passes on the pull request.
- [ ] After the release, `npm i -g <new release URL>` then `yeah --version` works on a clean machine.
- [ ] The old install URL either redirects or is documented as retired.
- [ ] No old name remains outside the intended compatibility code:

```bash
git grep -n -E 'dimbrici/yeah|dimbrici-yeah-|yet-another-harness|yeah\.tgz|YEAH_FRAMEWORK|yeah-framework'
```
