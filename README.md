# Orchestrator workflow source

This repository contains the editable sources for a coding-agent coordination harness: role instructions, three workflows, skills, helpers, and Pi extensions.
It is for people who already use coding agents and want to understand how several agents share work and evidence.
The Orchestrator assigns work and checks its outcome; workers implement, investigate, or review within stated boundaries.
The rules separate proposing, editing, reviewing, and approving so that no agent approves its own work.
They define permission boundaries and evidence duties, not a guarantee of correct or safe results.

Read [how it works](docs/how-it-works.md) for procedures and the [glossary](docs/glossary.md) for terms.
The [workflow overview](docs/workflows-overview.svg) provides a high-level picture; the detailed workflow sources define the rules.

## A one-minute example

Suppose a person requests a small change to an error message, with the intended wording already settled.
The Orchestrator checks scope, permissions, and whether planning is required.
For clear, bounded work without a Planner trigger, it may write the task and review briefs directly.
An authorized Executor edits only the named files in its own Git branch and worktree, then supplies a commit and evidence report.
A fresh Independent Reviewer checks the committed work without repairing it.
The Orchestrator verifies the report and worker state before accepting, blocking, or escalating the package.
Acceptance does not merge the change: integration requires its own recorded Git authorization and an assigned worker.
An unsettled wording or product question instead enters the Decision Workflow.

## Requirements and present limits

The described automated execution path needs separately configured Pi, Herdr, an available assigned model service, and installed framework documents, helpers, and extensions.
Its helpers and extensions need Bash, Python 3 with PyYAML, and the Node.js runtime used by Pi.
Git supports the required isolated branches, worktrees, and commits.
Extension entry files must stay beside their library files when installed.

The Orchestrator owns the local `tsk` task board as well as the ledger.
Dispatch accepts an optional board-task association; this does not establish a separately supported board-free operating mode.
The optional web-search extension needs a local SearXNG service; it is not required for offline coordination.
Network use still needs separate authorization.

You can inspect the roles, workflow rules, helper sources, and extension mechanisms in this checkout.
Two offline installers ship in this checkout, and neither one deploys extensions.
`node tools/yeah/cli.ts init|check|diff` installs, verifies, and previews the framework payload inside one consumer repository under its `.planning/orch/`, recording what it placed in `<project>/.planning/orch/init-record.json`.
`node tools/yeah/cli.ts install|check` still installs the machine-home payload from a git remote into `<home>/.pi/agent/orch/framework/`, unchanged.

### Installing `yeah`

- Install the latest release: `npm i -g https://github.com/dimbrici/yet-another-harness/releases/latest/download/yeah.tgz`.
- Install a specific release: `npm i -g https://github.com/dimbrici/yet-another-harness/releases/download/v<x.y.z>/yeah.tgz`.
- One-off use without installing: `npx -y https://github.com/dimbrici/yet-another-harness/releases/latest/download/yeah.tgz init`.
- Upgrade: `yeah upgrade` (or rerun the install command). Uninstall: `npm rm -g @dimbrici/yeah`.

The package carries the bundled CLI (`dist/yeah.js`) and the repo-mode framework payload under `framework/`, plus `.yeah-framework.json` naming the commit it was built from.
So an installed `yeah` resolves the same shas a checkout does, and needs no checkout, no git history, and no git binary for `init|check|diff`.
By default `--framework` is the package itself; `$YEAH_FRAMEWORK` names another framework root, and an explicit `--framework` wins.
`yeah --version` prints the version and the commit.
`yeah` needs `node >= 22`; `init`, `check` and `diff` exit 3 (`prerequisite`) on an older runtime and name the upgrade.
Installing straight from git (`npm i -g github:dimbrici/yet-another-harness`) is not supported: npm does not run `prepack` for git installs, so the bundle and marker would be missing.
The package is not on the npm registry yet; moving there later (with npm trusted publishing) changes only the release workflow and these install lines.
Full guide, including the renaming plan: [docs/installation.md](docs/installation.md).

Automated extension deployment is not available: extensions stay machine-home-scoped and `init` never writes an extensions root.
Existing sync tooling expects the deployed global layout, not this source layout.
Some extension checks depend on a local Pi loader; their presence does not establish portable validation or runtime readiness.
Source files, installed copies, and already loaded extensions can differ.

### Releasing `yeah`

Releases are cut by release-please; nobody bumps versions or pushes tags by hand.
On every push to `main`, `.github/workflows/release.yml` runs release-please, which keeps one release PR open that bumps `version` in `package.json` and writes `CHANGELOG.md` from the Conventional Commits merged since the last release.
Before 1.0, `feat` bumps the minor version, `fix` the patch version, and a breaking change (`!` or `BREAKING CHANGE:`) the minor version.
Merging the release PR makes release-please tag `v<x.y.z>` and create the GitHub Release; the same workflow then tests, packs and smoke-installs the tarball from that tag and attaches `yeah.tgz` (the stable name behind the `latest/download` URL) and `dimbrici-yeah-<x.y.z>.tgz` to the release.
It needs only the workflow's own `GITHUB_TOKEN`; there is no npm account, token, or registry step.
The tarball job refuses a tag whose commit is not on `main`.
The release PR is opened with `GITHUB_TOKEN`, so `checks.yml` does not run on it; it only touches `package.json`, `package-lock.json`, `CHANGELOG.md` and the manifest.
If branch protection on `main` ever requires status checks, the release PR will need them run another way (a PAT or GitHub App token for release-please), because checks do not run on it.
If the tarball job fails, re-run that job, or run the workflow by hand (`workflow_dispatch`) with the release tag to rebuild and re-attach the tarball.
Pull request titles must be Conventional Commits too, because a squash merge uses the title as the commit release-please reads; the `pr-title` check in `checks.yml` enforces this.
Branch names start with a Conventional Commit type (`feat/`, `fix/`, ...); a local hook, the same check and a repository ruleset enforce it (see [docs/contributing-checks.md](docs/contributing-checks.md#branch-names)).
One-time repository setting: Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests" must be on, or release-please cannot open its release PR.
Full guide: [docs/releasing.md](docs/releasing.md).

The tree also includes an advisory [explore-feature skill](framework/skills/explore-feature/SKILL.md).
The Orchestrator document routes it: for a vague or consequential request the Orchestrator may offer it, and one fresh agent in the existing Interlocutor role holds the conversation as an interim arrangement.
Its publication does not activate a fourth workflow or grant implementation authority.

The tree also includes a [write-pr skill](framework/skills/write-pr/SKILL.md). It governs the pull request as a document that teaches: the body states what changed, why, and what else was possible, in plain words with jargon defined on first use, and it carries a hard rule that nothing in the title, body, or commits describes the tooling that produced the change. The Execution Workflow routes it at delivery.

## Repository tour and ownership

- Source `.pre-commit-config.yaml` defines every repository check, and pre-commit is the only runner. See [docs/contributing-checks.md](docs/contributing-checks.md) for the hooks, the Makefile targets and the deliberate exceptions.

Before you commit, run `make checks`; the same hooks run in CI on every pull request, and
they need no installed packages and no network. The Makefile wraps them: `make checks`
runs every hook on every file, `make checks-full` adds the pre-push stage and its test
suite, `make fix` is the same hooks with the autofix hooks doing the repairs, `make test`
runs the suite alone, and `make hooks` installs the git hooks once, including the
commit-message check. Commit messages follow Conventional Commits; see
[docs/contributing-checks.md](docs/contributing-checks.md#commit-messages).

The `yeah` suite runs with `npm ci && npm test`; it needs the esbuild devDependency and, for the pack test, npm.
CI runs it on Node 22 and 24, never in a hook.
Running the `.ts` sources directly (`node tools/yeah/cli.ts <verb>`, the test suite) needs Node >= 23.6, which runs them with native type stripping; Node 22.18+ also strips types by default, which is what the Node 22 CI leg relies on.
The user floor for the released package stays `node >= 22`.

- Source `framework/roles/` contains role cards and replaceable routing assignments (`models.yaml`).
- Source `framework/skills/` contains skills with supporting references, evaluations, and license material.
- Source `framework/helpers/` contains five runtime helper sources with installed-layout assumptions, plus `check_scope.py` (the repository pre-commit scope gate).
- Source `pi-extensions/` contains versioned extensions; source `pi-extensions/lib/` contains their supporting library files. Installed copies are deployment output, not the source of truth.
- Source `docs/` contains supporting documentation, including the overview diagram's source and rendering.
- Source `README.md` is this entry point and the owner of the placement map below.

This source project owns `framework/`, `pi-extensions/`, `docs/`, and `README.md`. The framework source does not sit inside a consumer planning directory.
The existing consumer `.planning/` directory belongs to that consuming repository, not to the portable source payload.
Each consumer owns its workflow records; the Architect owns specifications and decisions, while the Orchestrator owns ledger and board control.
Records are created when needed, not as empty specification or decision placeholders.

## Source-to-installed map

The intended installed framework root is `~/.pi/agent/orch/framework/`.
Unless shown with a home prefix, installed destinations below are relative to that root, not to this checkout.
Extensions have a separate intended installed root, `~/.pi/agent/extensions/**`.
This table describes intended placement, not an installer or a copy, cleanup, release, or sync action.

| Editable source or consumer location | Intended installed path or status |
| --- | --- |
| `framework/roles/**` | `.planning/orch/roles/**` |
| `docs/legacy/REVIEWER-BRIEF-template.md` | Historical `.planning/workflow/REVIEWER-BRIEF-template.md`; legacy only |
| `framework/skills/**` | `.planning/orch/skills/**` |
| `framework/helpers/start-agent.sh` | `.planning/orch/roles/start-agent.sh` |
| `framework/helpers/routing_lookup.py` | `.planning/orch/roles/routing_lookup.py` |
| `framework/helpers/resolve_skills.py` | `.planning/orch/roles/resolve_skills.py` |
| `framework/helpers/relay-lib.sh` | `.planning/orch/relay-lib.sh` |
| `framework/helpers/relay-template.sh` | `.planning/orch/relay-template.sh` |
| `framework/helpers/check_scope.py` | Repository pre-commit check only; excluded from consumer runtime payload |
| `.uml/policy.json` | Repository ring-boundary policy shared by `check_scope.py` and `sketch-design`; excluded from runtime payload |
| `pi-extensions/**` | `~/.pi/agent/extensions/**` |
| `docs/**` | Excluded from runtime payload; existing installed `.planning/docs/**` stays unchanged |
| `README.md` | Excluded from runtime payload |
| `package.json` | Package manifest only for `@dimbrici/yeah`; its `files` list ships the repo-mode payload, not an installed framework path |
| `LICENSE` | MIT license for the repository and `@dimbrici/yeah`; npm packs it automatically; excluded from runtime payload |
| `.gitignore` | Repository only; excluded from runtime payload |
| `.github/workflows/release.yml` | Repository CI only; runs release-please on `main` and attaches the `yeah` tarball to each GitHub Release; excluded from runtime payload |
| `.github/scripts/**` | Repository CI only; the release tarball's pack and smoke-install scripts, also run by the `release-dry-run` check; excluded from runtime payload |
| `release-please-config.json` | Repository CI only; release-please settings for `@dimbrici/yeah`; excluded from runtime payload |
| `.release-please-manifest.json` | Repository CI only; release-please's record of the last released version; excluded from runtime payload |
| `CHANGELOG.md` | Written by release-please; excluded from runtime payload |
| `.github/dependabot.yml` | Repository CI only; weekly Dependabot updates, with a 7-day cooldown, for npm devDependencies and GitHub Actions; excluded from runtime payload |
| Consumer `.planning/**` | Excluded from this source project's runtime payload; consumer-owned |

The legacy reviewer template does not replace the [current review template](framework/skills/deliver-task/templates/review-brief.md).
Excluding these supporting docs does not remove existing installed documentation or other legacy paths.
Installed `start-agent.sh` expects `models.yaml`, `routing_lookup.py`, and `resolve_skills.py` beside itself in installed `.planning/orch/roles/` and the skills directory at `.planning/orch/skills/`.
The relay helpers expect the installed framework's planning layout.
Their source locations are for editing and preservation, not direct execution.

## Consumer records and maintenance

The intended consumer organization uses `.planning/orch/`, `.planning/specs/`, `.planning/decisions/`, and `.planning/ledger/`.
These consumer paths hold framework documents, specifications, decisions, and work records, respectively.
This layout description does not migrate a consumer or create its records.
Existing consumer `.planning/docs/` and legacy paths remain untouched without separate authorization.
Existing sync tooling reads installed `<framework-home>/.planning/` and enumerates its files; it does not consume source `framework/` directly.

Keep imported framework material lossless unless a separate change authorizes content edits.
Any change to layout, ownership, or placement must update this README in the same change.
Deployment, sync changes, and consumer migrations need their own authorization.
For the operating procedures and record ownership details, continue to [how it works](docs/how-it-works.md).

## License

The repository and the `@dimbrici/yeah` package are MIT-licensed; see [LICENSE](LICENSE).
Bundled third-party skills keep their own license files, for example `framework/skills/review-structure/LICENSE` (MIT).
Those license files ship with the package.
