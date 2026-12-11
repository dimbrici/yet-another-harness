# Port the workflows to skills and wire them together

Status: complete (2026-12-11). Slices 1–8 merged (PRs 33, 37, 41 and 50); `check_scope.py` on `main`
reports 0 violations and 0 cycles. Open question 5 stays open as a follow-up.

## Problem, measured

`md_uml.py` reads every reference between framework files (file names, `skills/<name>`, back-ticked
skill names, role-card `skills:` lists) and hands the graph to uml-viewer. With the rule *a file may
use only its own ring or an inner one* and today's directories ranked
`skills < workflows < agents < helpers`:

| measure | at start | after slice 2 | after slice 3 | after slice 4 | after slice 5 | after slice 6 | after slice 7 | after slice 7b | after slice 8 | target |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| modules / reference edges | 34 / 121 | 30 / 120 | 28 / 102 | 28 / 103 | 21 / 54 (templates count inside `deliver-task`) | 24 / 62 | 25 / 63 | 24 / 60 | **25 / 59** | 26 / 59 |
| skills (incl. workflow docs) | 17 | 13 | 11 | 11 | 10 | 10 | 10 | 10 | **10** | **10** |
| dependency-rule violations | **25** (workflow → role doc 11, template → role doc 10, `principle-never-block` → orchestrator/brief rules 2, `HERDR_USAGE.md` → helpers 2) | 24 | 24 | 18 (workflow or template → role doc 17, `orchestrator` → `herdr-usage` 1) | 1 (`orchestrator` → `herdr-usage`, slice 7b) | 1 (`orchestrator` → `herdr-usage`, slice 7b) | 1 (`orchestrator` → `herdr-usage`, slice 7b) | 0 | **0** | 0 |
| two-way references (cycles) | **21**, of which 10 are role doc ↔ workflow or template | 21 | 19 (none between skills) | 19 (`house-rules` ↔ workflows 4, until slice 5) | 2 (`orchestrator` ↔ routing file, `start-agent` ↔ `routing_lookup`; slices 6–7) | 1 (`start-agent` ↔ `routing_lookup`; slice 7) | 0 | 0 | **0** | 0 |
| skills nothing uses | **5**: `code-factory` and all four `principle-*` | 1 (`principle-never-block-on-the-human`, slice 4) | 1 (same) | 0 | 0 | 0 | 0 | 0 | **0** | 0 |
| skill paths in briefs | hand-written absolute paths, "never auto-loaded" | same | same | same | same | same | ids, resolved by code | ids, resolved by code | **ids, resolved by code** | ids, resolved by code |

Workflows and roles define each other (each says "defined once in the other"), templates reach up
into role docs, and the principle skills (the T282 gap) bind to nothing.

## Design: four rings, roles as bindings, runtime outside

Inner first. A file may use its own ring or an inner one, never an outer one. Every file in the two
inner rings is a skill; `metadata.scope` says which ring.

### 1. portable skills (`scope: portable`)

Know nothing of roles, ledger, markers, briefs or Herdr; any agent could load one elsewhere.
Names are verb + object and say when to load the skill, except the hub.

| skill | built from | what it is for |
| --- | --- | --- |
| `code-factory` | `ub-mode` (unclebob, vendored; body unchanged) + `principle-redesign-from-first-principles`, `principle-subtract-before-you-add`, `principle-test-behavior-not-implementation`, `anti-overengineering` as `references/` | How every code change is made: Make it Work → Make it Right → Practice. `LOCAL.md` holds this repository's overrides. Everything else uses it. |
| `measure-code` | new | Run crapper, dryer, mutator; thresholds; snapshots in `.metrics/`. |
| `review-structure` | `architecture-audit` + `modularity-review` + `reviewing-code-modularity-skill` + `refactor-analysis` | One structural review with three modes: **diff** (a change), **discover** (find refactor candidates), **boundaries** (layering, coupling). |
| `refactor-code` | `safe-refactor` + `refactoring-patterns` | Behaviour-preserving change: pre-flight, loop, pattern catalogue. |
| `sketch-design` | new; points to uml-viewer | Design with diagrams, not only measurement: **map** today's code, **what-if** regroupings (proposals), **sketch** a not-yet-written design as stubs (this document's `target_model.py` is the first one), **overlay** `.metrics/` colours. Holds `md_uml.py` and a policy example; the uml-viewer engine stays external. |
| `explore-feature` | `feature-exploration` | Explore an idea into a brief. |
| `write-pr` | `pr-authoring` | PR body rules, no tool attribution. |

The merges remove the two cycles left inside the old skills directory
(`architecture-audit ↔ modularity-review`, `refactoring-patterns ↔ safe-refactor`). Inside the portable
ring the order is `code-factory` < `measure-code` < `sketch-design` < the rest: a skill names only skills inner to it, and
a hand-off to a sibling (review → refactor, sketch → review) is the caller's routing, written in the role
or workflow, not in the skill.

### 2. harness skills (`scope: harness`)

Know the harness: roles by **id** (`implementation`, `reviewer`, …), ledger, markers, briefs.
They never link a role card.

| skill | built from | sections |
| --- | --- | --- |
| `house-rules` | control-plane invariants in `ORCHESTRATOR_AGENT.md` + `principle-never-block-on-the-human` | Authorization, Risk, Evidence, Callbacks and markers, Ledger and states, Classify and route, Never block on the human |
| `settle-question` | `DECISION_WORKFLOW.md` | Question pool, Research / Major / Minor lane, Conformance, Batch, Markers |
| `deliver-task` | `EXECUTION_WORKFLOW.md` + `REFACTORING_WORKFLOW.md` (as the refactor variant) | Plan, Start, Review, Fix, Finish, Refactor variant, Markers. Owns `templates/`: `plan-brief`, `task-brief`, `review-brief`, `fix-brief`, `brief-rules`. |

Naming roles by id removes 21 of the 25 violations and all 10 role ↔ workflow cycles; the other 4
go when never-block moves into `house-rules` (done in slice 4) and the Herdr usage note is retired into
the tools (slice 7b).

### 3. roles (`framework/roles/`, was `framework/agents/`)

Each role card shrinks to identity, authority and markers, plus front matter that binds it to skills
and the section of each that applies:

```yaml
---
role: implementation
skills:
  - deliver-task   # Start, Fix
  - code-factory
  - measure-code
  - refactor-code
---
```

| role card | skills |
| --- | --- |
| orchestrator | `house-rules`, `settle-question`, `deliver-task`, `code-factory#Practice` |
| planner | `deliver-task#Plan`, `code-factory#Sequence work`, `review-structure#Discover`, `sketch-design` |
| executor | `deliver-task#Start,Fix`, `code-factory`, `measure-code`, `refactor-code` |
| reviewer | `deliver-task#Review`, `code-factory#Then Make it Right`, `measure-code`, `review-structure#Diff` |
| architect | `settle-question`, `deliver-task#Refactor variant`, `code-factory#Architecture`, `review-structure#Boundaries`, `sketch-design` |
| interlocutor | `settle-question#Major lane`, `explore-feature`, `sketch-design` |
| deliberation | `settle-question#Minor lane` |
| researcher | `settle-question#Research lane` |

`interlocutor`, `deliberation`, `researcher` are defined today only inside the decision workflow;
they get the same thin card. `orchestrator-routing.yaml` becomes `roles/models.yaml` (it says which
model each role runs on). Routing role ids and marker names do not change.

### 4. helpers (runtime)

Outermost. `start-agent.sh` already reads the models file; it also reads the role card through a
new `resolve_skills.py` and passes the resolved `SKILL.md` paths to the pi launch. Binding becomes
code, not memory: the lesson that produced `start-agent.sh` (2026-10-01) and T282 ("put
determinism in code, judgement in the model"). `check_scope.py` runs in pre-commit and fails on any
outward reference; it reads the ring order from `.uml/policy.json`, so the picture and the check
share one rule.

### Local deltas (`code-factory/LOCAL.md`)

code-factory's Practice section collides with this framework's authority rules. The framework wins:

- "Push to the main line at the end" → the Executor never pushes or merges; merge-back is an
  authorized worker step (`deliver-task#Finish`, `auto`/`pending`).
- "Worktree Cleanup … reclaim the disk" → the Orchestrator never creates or disposes worktrees; only
  an assigned, authorized worker does.
- "Commit often" → the Executor commits only its contracted paths.

### Wiring at dispatch

1. Human → Orchestrator session (role card `orchestrator` loads `house-rules` + the two workflows).
2. `house-rules#Classify and route` picks `settle-question` or `deliver-task` (refactor variant
   when the work is behaviour-preserving).
3. The brief names skills by **id** and section (`code-factory`, `deliver-task#Start`), never by
   absolute path; `brief-rules`' "explicit paths" rule becomes "explicit ids".
4. `start-agent.sh <role> …` → `models.yaml` (model) + role card (skills) → `resolve_skills.py` →
   pi launch with those skills. No auto-discovery: the framework still installs to
   `.planning/orch/skills/`, outside pi's `.agents/skills` discovery (yeah R6 stays valid).
5. The worker's final message carries the marker; the relay wakes the Orchestrator;
   `house-rules#Callbacks and markers` verifies.

## Migration slices (each leaves the tree green, each reviewable)

1. **Vendor code-factory** — done in this branch: `framework/skills/code-factory/` (upstream
   `ub-mode`) + `PROVENANCE.md`.
2. **Fold principles** — done in this branch: the three `principle-*` bodies and
   `anti-overengineering` are `code-factory/references/`; `LOCAL.md` added; a marked local section
   at the end of `SKILL.md` points to both (upstream body unchanged); `metadata.scope` on every
   skill; every `anti-overengineering` mention in roles, workflows and skills now names
   `code-factory` (`references/anti-overengineering.md`). `docs/workflows-overview.*` keep the gate's
   name and are redrawn in slice 8.
3. **Merge and rename portable skills** — done in this branch: `review-structure` (modes diff, discover,
   boundaries; the vendored modularity `references/`, `evals/`, `LICENSE`, with `PROVENANCE.md`),
   `refactor-code` (pre-flight and loop, with the pattern catalogue as `references/patterns.md`),
   `explore-feature`, `write-pr`; new `measure-code` (crapper, dryer, mutator; `.metrics/`; thresholds
   from `code-factory`) and `sketch-design` (map, what-if, sketch, overlay; holds `md_uml.py` and
   `policy.example.json`). Role docs, workflows, templates (the legacy reviewer template too), README
   and `docs/how-it-works.md` name the new skills. `docs/workflows-overview.*` keep the old names and are
   redrawn in slice 8.
4. **Extract `house-rules`** — done: `framework/skills/house-rules/` holds Authorization, Role
   independence, Risk, Evidence, Failures and recovery, Callbacks and markers, Ledger and states,
   Classify and route, and Never block on the human, moved word for word from `ORCHESTRATOR_AGENT.md`
   and the pstack principle (now `references/approval-required.md`, with `PROVENANCE.md`).
   `ORCHESTRATOR_AGENT.md` keeps pre-pool exploration, the Architect pointer and Routing. Workflows,
   `BRIEF_RULES.md` and the planner card point at `house-rules`. `orchdoc.ts` injects the role doc,
   `house-rules/SKILL.md` and its approval list into the Orchestrator's prompt every turn, so the rules
   are still delivered (the installed extension must be redeployed).
   `HERDR_USAGE.md` is trimmed, by the human's choice, to `framework/helpers/herdr-usage.md` (installed
   at `.planning/orch/agents/herdr-usage.md`): only the rules no tool enforces yet (tab and session
   naming, closing empty tabs, the four-level sweep, panes that are not ours) plus relay facts
   `orch-dispatch.md` does not state yet. Relays, lane state and the tool reference live only in
   `orch-dispatch.md`; artifact disposal moved to the executor card. The one violation left by it,
   `orchestrator` → `herdr-usage`, goes in slice 7b.
5. **Port the workflows** — done: `DECISION_WORKFLOW.md` is `framework/skills/settle-question/`;
   `EXECUTION_WORKFLOW.md` and `REFACTORING_WORKFLOW.md` are `framework/skills/deliver-task/` (sections Plan
   with Package sizing, Briefs, Start, Review, Fix, Finish, States and task ledger, Markers, Refactor variant).
   Text moved word for word; lifecycle steps keep their numbers 1–11 as `**Step N.**` paragraphs, because
   markdownlint rejects a numbered list that does not start at 1. The templates are
   `deliver-task/templates/` (`brief-rules`, `plan-brief`, `task-brief`, `review-brief`, `fix-brief`).
   Harness skills and templates no longer point at role cards at all, by file or by id: what they
   needed from the cards (the executor, reviewer and planner markers, the simplicity bar, the reviewer's
   standing rules RC1–RC12, findings and report sections) moved into `deliver-task`, and the cards point
   at it. `md_uml.py` now counts "the `x` role card" as an edge, so a pointer by id cannot hide.
   `house-rules` names no workflow any more; the routes moved to the `orchestrator` card. The two
   workflow skills do not name each other: unsettled work goes to "decision work", routed by the card. The legacy reviewer template moved to `docs/legacy/`.
   The installer (`tools/yeah/map.ts`) drops its `workflows` root and the selection options only it used;
   repo mode retires the old installed files, home mode leaves a stale `.planning/orch/workflows/` that
   can be deleted by hand.
6. **Role cards** — done: `framework/agents/` moved to `framework/roles/` (`orchestrator.md`,
   `planner.md`, `executor.md`, `reviewer.md`, `architect.md`), each with `role:` and `skills:` YAML
   front matter; added the three thin decision-side cards (`interlocutor.md`, `deliberation.md`,
   `researcher.md`); renamed `orchestrator-routing.yaml` to `framework/roles/models.yaml` and dropped
   its back-reference to the orchestrator card, eliminating the `orchestrator ↔ routing` cycle. Updated
   `start-agent.sh`, `orchdoc.ts`, `orch-dispatch.ts`, `tools/yeah/map.ts` (root `roles` at
   `.planning/orch/roles/`), `package.json`, README and docs. Scan drops from 2 cycles to 1
   (`start-agent` ↔ `routing_lookup`, slice 7); the single violation remains `orchestrator` →
   `herdr-usage` (slice 7b).
7. **Dispatch wiring** — done: added `framework/helpers/resolve_skills.py` (reads role-card
   front matter, resolves skill ids to installed `SKILL.md` paths, fails closed on missing or
   invalid bindings; tested in `framework/helpers/tests/test_resolve_skills.py`), wired both
   `start-agent.sh` and `pi-extensions/orch-dispatch.ts` to pass repeatable `--skill <path>` flags
   to `pi`, shipped `resolve_skills.py` in `tools/yeah/map.ts` and `package.json`, switched
   `brief-rules.md`, brief templates, and role cards to explicit skill ids, and dropped the
   back-reference to `start-agent.sh` in `routing_lookup.py`'s docstring. Scan reaches **0 cycles**
   (25 modules, 63 edges, 1 remaining violation `orchestrator` → `herdr-usage` for slice 7b).
   7b. **Retire `herdr-usage.md` into the tools** — done: added `pi-extensions/lib/orch-hygiene.mjs`
   (tested in `pi-extensions/test/orch-hygiene.test.mjs`) and wired `orch_dispatch` (`<task>_<role>`
   and `<task> - <description>` validation), `orch_stop` (protects labelled layout panes and closes
   the tab once its last pane is gone), and `orch_sweep` (kills stale relays, closes empty tabs in
   this workspace only, lists untracked files in linked worktrees, prunes gone worktrees). Moved the
   remaining relay facts into `pi-extensions/orch-dispatch.md` and deleted
   `framework/helpers/herdr-usage.md`. Scan reaches **0 violations and 0 cycles** (24 modules, 60 edges).
8. **Lever** — done: added `.uml/policy.json` (four rings `portable < harness < roles < helpers`),
   made `md_uml.scan()` callable standalone without `uml-viewer`, added
   `framework/helpers/check_scope.py` (tested in `framework/helpers/tests/test_check_scope.py`) and
   wired it as the `framework-scope` hook in `.pre-commit-config.yaml` (`make checks`), updated
   `README.md`, `docs/contributing-checks.md`, and redrew `docs/workflows-overview.{reladraw,svg,md}`.
   Acceptance met: `check_scope.py` passes in `make checks` with 25 modules, 59 edges, **0 violations**,
   and **0 cycles**.

Acceptance for the whole port: `md_uml.py` over the real `framework/` reports 0 violations and no
cycle, and `check_scope.py` passes in `make checks`.

## Open questions (closed 2026-12-11)

1. `deliver-task` as one skill with sections, or five `task-*` skills? **One skill with sections**
   (Plan, Briefs, Start, Review, Fix, Finish), shipped in slice 5.
2. `sketch-design`: point to uml-viewer or vendor it? **Point to it.** The skill holds `md_uml.py`
   and its conventions; since slice 8 `md_uml.scan()` also runs without uml-viewer.
3. `measure-code` runs project tests via crapper/mutator: allowed by default, or per brief?
   **Per brief.** `code-factory/LOCAL.md`: run them only where the brief authorizes it, and only if
   installed; report a missing tool instead of installing it.
4. Does pi accept skill paths at launch? **Yes.** `pi` supports repeatable `--skill <path>`;
   `start-agent.sh` passes them since slice 7.
5. Drop the external `code-quality` skill in favour of `code-factory`? **Still open.** The
   line-by-line check was not done; `roles/executor.md` and `deliver-task/templates/brief-rules.md`
   still cite the external skill. Left as a follow-up, outside this port.

## Evidence files

- `framework/skills/sketch-design/md_uml.py` — framework scanner for uml-viewer (moved there in slice 3).
- `policy-current.json` — today's tree, the ring rule, and a proposal regrouping today's files.
- `target_model.py` — the target layout as one table; writes stub files to `target-model/`.
- `policy-target.json` — same rule over the target rings `portable < harness < roles < helpers`.

Rebuild, from this directory with `M=../../framework/skills/sketch-design/md_uml.py`: `python3 $M ../../framework --uml-viewer <skill> --policy policy-current.json --out current.html`
and `python3 target_model.py target-model && python3 $M target-model/framework --uml-viewer <skill> --policy policy-target.json --out target.html`.
