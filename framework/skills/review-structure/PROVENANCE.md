# Provenance

`review-structure` merges four former skills of this repository:

- `architecture-audit` → **boundaries** mode.
- `modularity-review` → the abstraction test and the five lists in **discover** mode.
- `refactor-analysis` → **discover** mode (its `discovery` mode) and **diff** mode (its `review` mode, with the BLOCKING / NON-BLOCKING / NO ACTION classification).
- `reviewing-code-modularity-skill` → the non-negotiables, the deepening step, `references/`, `evals/` and `LICENSE`.

`references/`, `evals/` and `LICENSE` are vendored from:

- Source: <https://github.com/tyshkovskii/reviewing-code-modularity-skill>
- License: MIT, Copyright (c) 2026 Artur Tyshkovskii (see `LICENSE` beside this file)
- Vendored: before 2026-10-22 (present in this repository's T214 baseline); the upstream commit was not recorded.

Local changes to the vendored files:

- The upstream `SKILL.md` and `README.md` are dropped; `SKILL.md` here is this repository's own.
- Upstream modes are renamed: Mode A (fast review) → diff, Mode B (friction scan) → discover, Mode C (candidate deepening) → the Deepen step of discover. Mode D (implementation) moved to `refactor-code`. `references/review-report.md`, `references/decision-records.md` and `evals/evals.json` use the new names.
- `evals/evals.json` names the skill `review-structure`.
