# Installing yeah

`yeah` is the CLI that installs the framework's owned files into a repository (`init`, `check`, `diff`) and updates itself (`upgrade`).
Its package name is `@dimbrici/yeah`, and it ships as a tarball attached to each GitHub Release.
It is not on the npm registry.
For how a release is made, see [releasing.md](releasing.md).

## Install

Install the latest release:

```bash
npm i -g https://github.com/dimbrici/black-museum/releases/latest/download/yeah.tgz
```

Install a specific release:

```bash
npm i -g https://github.com/dimbrici/black-museum/releases/download/v<x.y.z>/yeah.tgz
```

Run once without installing:

```bash
npx -y https://github.com/dimbrici/black-museum/releases/latest/download/yeah.tgz <verb>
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

`npm i -g github:dimbrici/black-museum` does not work.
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

## The repository rename

The harness and its repository are now called `black-museum`.
The package is still `@dimbrici/yeah` and the command is still `yeah`.

GitHub redirects the old repository URL, so old install lines still download.
`yeah upgrade` from a release built before the rename stops with `unexpected redirect target`.
Install once from the new URL, using the first command on this page, after a release that carries the new URL is out.
