# Repository checks

Every check is a [pre-commit](https://pre-commit.com/) hook. Most come from upstream hook
repositories, pinned by tag; `pre-commit autoupdate` moves the pins. Three hooks are local
because no upstream hook covers them: this repository's privacy rules, the extension test
suite, and the commit-message guard. The first two are inline `entry:` commands; the guard
is `tools/check-commit-message.sh`, tested beside the extension suite. Two hooks inspect
commit messages instead of files; see [Commit messages](#commit-messages).

## Install

pre-commit must be installed once, because `pre-commit install` writes a git hook that
calls the installed binary. Any of these works; the repository does not care which:

```bash
uv tool install pre-commit      # uv
pipx install pre-commit         # pipx
brew install pre-commit         # Homebrew
```

Then, in the clone:

```bash
make hooks
```

This installs three git hooks: pre-commit, commit-msg and pre-push. A plain
`pre-commit install` does the same, because `.pre-commit-config.yaml` lists all three in
`default_install_hook_types`. A clone without them
still commits; it just runs no checks. Repeat `make hooks` after a fresh clone, not after
every change.

The first run fetches the hook repositories into `~/.cache/pre-commit`; later runs use the
cache.

## Make targets

The `Makefile` wraps the commands, so nobody has to remember paths or flags.

| Target | Runs |
| --- | --- |
| `make checks` | `pre-commit run --all-files`, every hook on every file |
| `make checks-full` | the same, then `--hook-stage pre-push`, which runs the extension test suite and the code metrics |
| `make fix` | the same hooks, which is where the autofix hooks live (whitespace, final newlines, Markdown) |
| `make test` | `node --test` over `pi-extensions/test/*.test.mjs` and `tools/metrics/test/*.test.ts`, with `ORCH_RELAY_LIB` set to the tracked fixture |
| `make metrics` | crapper and dryer over the tree, report only (see [Code metrics](#code-metrics)) |
| `make metrics-install` | install crapper, dryer and mutator at the pinned versions |
| `make hooks` | `pre-commit install` for the pre-commit, commit-msg and pre-push stages |

`make checks` is the default target. The same two pre-commit commands run in CI on every
pull request, through the upstream `pre-commit/action`.

## What runs

| Hook | Source | What it enforces |
| --- | --- | --- |
| trailing-whitespace, end-of-file-fixer, mixed-line-ending, fix-byte-order-marker | pre-commit-hooks | whitespace, line endings, byte-order marks, with autofix |
| check-yaml, check-json | pre-commit-hooks | configuration files parse |
| check-merge-conflict | pre-commit-hooks | no conflict markers committed |
| check-added-large-files | pre-commit-hooks | 512 KB limit |
| check-executables-have-shebangs, check-shebang-scripts-are-executable | pre-commit-hooks | a shebang and an executable bit travel together |
| detect-private-key | pre-commit-hooks | private key blocks |
| detect-secrets | Yelp/detect-secrets | credentials and high-entropy strings |
| markdownlint | markdownlint-cli | Markdown structure, with autofix |
| actionlint | rhysd/actionlint | GitHub Actions workflow syntax and expressions, plus shellcheck over `run:` blocks when shellcheck is on PATH |
| zizmor | zizmorcore/zizmor-pre-commit | GitHub Actions security: template injection, broad permissions, unpinned actions, persisted credentials, Dependabot cooldown |
| shellcheck | shellcheck-py | shell syntax and static analysis |
| ruff | ruff-pre-commit | Python |
| repo-privacy | local, inline grep | machine paths, personal email addresses, replaced customer names |
| repo-tests | local, inline command, pre-push | `node --test` over the extension suite and the metrics scripts' tests |
| code-metrics | local, `tools/metrics/measure.sh`, pre-push | crapper and dryer, report only; skipped with a notice when they are not installed |
| commit-message-guard | local, `tools/check-commit-message.sh`, commit-msg | no AI credit lines and no co-author trailer in any casing; the author, committer and signer are not an AI tool or agent |
| conventional-pre-commit | compilerla/conventional-pre-commit, commit-msg | the commit message follows Conventional Commits |

No hook parses JavaScript or TypeScript on its own. The test suite loads those files for
real, which is stronger evidence than a syntax check, so `repo-tests` covers them.

Markdown link targets are not verified: markdownlint checks structure, and no maintained
hook checks relative targets without a nodeenv bootstrap or a Rust build from source. A
broken relative link in the docs is caught only by the reader.

## Code metrics

[crapper](https://github.com/unclebob/crapper) (CRAP per function),
[dryer](https://github.com/unclebob/dryer) (structural duplication) and
[mutator](https://github.com/unclebob/mutator) (mutation testing) are the tools
code-factory's Make it Right steps name. The thresholds are code-factory's: CRAP under
10, duplicate pairs at 0.8 or above removed, no surviving or uncovered mutants.

Everything lives in `tools/metrics/`. `requirements.txt` pins the three tools by commit
(none is on PyPI) and pins tree-sitter-language-pack to 1.29.0: its 2.x releases
removed the `download()` helper all three call. `install.sh` (or `make metrics-install`)
installs them into `~/.cache/yet-another-harness/metrics-venv`, outside the tree, since
the tools would otherwise measure the environment. `measure.sh` looks there first, then
on `PATH`.

Locally, `make metrics` and the pre-push `code-metrics` hook run crapper and dryer, print
one summary line and write the full report to `.metrics/report.md`. Coverage comes from
the node suites (`tools/metrics/suite.sh all --coverage`), so the suite runs a second time
on push, which adds about a minute. Without the tools installed the hook prints a notice
and passes.

In CI, the `code metrics` workflow installs the pinned tools and fails if they cannot run.
On a pull request it measures the base and the head in the same run and compares them,
so no `.metrics/` snapshot is committed to go stale; it runs mutator on the changed
source files, each against the suite that owns it (`mutate.sh`); and it writes one
report to the job summary and to a single pull request comment that later runs edit in
place. A pull request from a fork gets the summary only, because its token cannot
comment. On `main` it measures the head alone.

The workflow is report only: a number never fails it. Once the reports have been
trusted for a while, the plan is to pass `--fail-on-regression` to `report.ts`, which
then fails on a function above the CRAP threshold that is new or got worse, a new
duplicate pair, or a surviving or uncovered mutant in a changed file.

What the tools do not see: shell scripts (no tool reads them), JavaScript for dryer
(it reads `.ts` but not `.mjs`), and the coverage of extensions the tests load through
jiti, which node's coverage does not record, so those files score 0% and their mutants
count as uncovered.

## Commit messages

Two hooks govern the message, at different moments.

`conventional-pre-commit` runs at the `commit-msg` stage and requires a Conventional Commit:

```text
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

The type is one of `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`,
`revert`, `style`, `test`. The scope is optional. The description is required and starts
after the colon and one space. It accepts a scope without restricting which scopes may be
used.

Two examples:

```text
feat(checks): enforce conventional commit messages
fix: reject an empty description after the colon
```

A message that names no type, such as `updated the checks`, fails. So does a missing colon.

`commit-message-guard`, also at the `commit-msg` stage, rejects a message that:

- carries a co-author trailer, whoever it names and in any capitalization;
- credits an AI tool or agent with `generated with`, `generated by`, `written with`,
  `written by` or `assisted by`;
- contains a vendor no-reply trailer address;
- contains a tool session line such as `claude-session:`;
- contains the robot signature.

It also rejects a commit whose author, committer or signer is an AI tool or agent, such as
a name of `Claude` with a vendor no-reply address, or the bot login `claude[bot]`. A human name such as
`Devine Smith` passes, because tool names match only as whole words.

The guard does not judge spelling, grammar or factual accuracy. It reads the message file
git prepares and fails the commit before the commit exists. The same script has `--stdin`,
`--range A..B`, `--text` and `--identity` modes for scripts and audits:

```bash
tools/check-commit-message.sh --range 7098405
tools/check-commit-message.sh --identity 'dimbrici <43417646+dimbrici@users.noreply.github.com>'
```

`--range` checks every commit in the range: its message, author, committer and signer. It
prints the number of commits examined and every flagged commit, with the identity that
matched. If a commit is flagged for its identity, set `git config user.name` and
`user.email` to your own identity. A commit already made with an agent identity needs
`git commit --amend --reset-author`, or a rebase with
`--exec 'git commit --amend --no-edit --reset-author'`.

To commit without these checks, add `--no-verify`:

```bash
git commit --no-verify -m "updated the checks"
```

`--no-verify` skips every hook, not just the message hooks: the trailing-whitespace,
privacy and `repo-tests` checks do not run either. Use it for an emergency, and expect a
reviewer to ask why. A local commit made with `--no-verify` is not inspected later.

Squash merges are created on the server, where no local hook runs. That is how the existing
trailer lines reached `main`: three squash commits (`fbba10f`, `e8728d4`, `ef2a781`) carry
14 of them. So the `pr-title` job in `.github/workflows/checks.yml` runs the guard's `--text`
mode over `github.event.pull_request.title` and `github.event.pull_request.body` on every
pull request. That is the layer that binds a squash merge, because GitHub uses the PR text
as the squash commit message.

What does not run where:

- `pre-commit run --all-files` runs neither message hook. That command runs file hooks only,
  and no file is a commit message, so `make checks`, `make checks-full` and the CI jobs
  verify file contents and not message wording.
- The pull-request check runs `--range` over every commit of the pull request, with the
  messages and the author, committer and signer identities. That catches a commit that
  bypassed the local hook with `--no-verify`, and it is the layer that sees a merge or rebase
  that keeps the original commits.
- A trailer already on `main` is not removed by this change. Removing it needs a history
  rewrite, which this repository does not do.

The local hook protects commits made in a clone with hooks installed. The pull-request check
protects the squash commit text. Neither one makes an unsafe message impossible if a
contributor bypasses both.

## Configuration files

- `.pre-commit-config.yaml` — the hooks and their pins, plus two inline local hooks and the
  local commit-message guard.
- `.markdownlint.yaml` — long prose lines, deliberate repeat headings, embedded HTML and
  table pipe alignment are allowed; everything else must pass.

There is no `pyproject.toml` and no `uv.lock`: this is not a Python project. pre-commit owns
each hook's environment, so the repository only records the pins.

## Deliberate exceptions

- **No prettier.** Its pre-commit mirror bootstraps node through `nodeenv`, which fails on
  this machine, and running it over the prose documents rewrites them wholesale. Whitespace
  is covered by pre-commit-hooks; the formatting rules are: two spaces, LF endings, one
  final newline, no trailing whitespace. Make recipes keep their tabs, which are the
  separator rather than a formatting choice.
- **shellcheck ignores SC1091 and SC2034.** The helper templates source `relay-lib.sh` from
  the consumer's `.planning/`, which does not exist in this repository, and they assign
  placeholder variables that the generated script reads.
- **The relay fixture is not executable.** `pi-extensions/test/fixtures/relay-lib.sh` is
  sourced by tests, and its mode is part of the deployed-copy evidence.
- **Secrets in the pin table.** The pinned SHA-256 digests in
  `pi-extensions/test/orch-events.test.mjs` are inline-allowlisted rather than baselined, so
  the allowlist sits next to the reason.
- **`checks:allow`.** Write alpha, beta, gamma instead of `masking`, `tskctl` and `trino`, the replaced customer names; a line that must name them carries this marker. <!-- checks:allow -->
- **No personal addresses.** Allowlisted exceptions are `example.com`, `example.org` and
  `*.users.noreply.github.com`; everything else is reported.

## Add a check

Add an upstream hook to `.pre-commit-config.yaml` and run `pre-commit autoupdate`. Only
when no upstream hook exists, add a `repo: local` hook. Keep a one-line check as an inline
`entry:`; put logic worth testing in `tools/` and put its tests in `pi-extensions/test/`, so
pre-commit can run it and `make test` can prove it.
