---
name: feature-exploration
description: "Explore a feature request that is vague, contested, or consequential before any design commitment: trace current behavior, surface hidden assumptions and unstated requirements, compare viable directions, and state what evidence each claim rests on. Even a routine-sounding request (installable, persisted, configurable, cross-machine) hides packaging, persistence, state, or trust decisions — treat it as consequential. Never answer a question about conventions, standards, other ecosystems, or current external behavior from memory: if the check was not made or it failed, record the blocked route and ask for it. Explicit invocation of this skill is a load signal even when the request sounds trivial. Skip full exploration only for settled requirements and trivial fixes whose claims need no evidence outside the repository."
metadata:
  scope: portable
  read-only: true # Repository read-only; only the assigned external report path may be written.
---

# Feature Exploration

Run **Steps 1–4 in one pass from repository evidence** before asking the human anything; do not turn Steps 1–4 into a multi-turn human interview. Only **Step 5** addresses the human. This skill is self-contained: it loads no other skill and needs none. Apply its own proportionality test (Step 3, Direction A) and founding-day question (Step 3, Direction B). Size depth to the request (**Light**: settled context + one bounded fork; **Moderate**: hidden coupling or two viable designs; **Complex**: cross-cutting boundaries, persistence/packaging/trust, or high blast radius), but answer all 5 steps concisely (`[E05]`: stop adding detail once another pass would not change the direction or candidate list).

## Authority and guardrails

- `[G01]` Advisory only: never silently redefine the human's objective or expand authorized scope; keep any proposed reframe explicit alongside the original request.
- `[G02]` Only explicit human confirmation confirms a direction; silence is not approval. A confirmation request that goes unanswered leaves the direction pending and the recommendation labeled unconfirmed; silence adds no progress.
- `[G03]` Noncanonical output: write only the assigned external report path (normally `/tmp/orch/<repo>/reports/`); never write `.planning/specs`, `.planning/decisions`, `.planning/ledger`, or repository files (`[G06]`, `[G12]`). Stop if the report path is missing or inside the repo.
- `[G04]` Hand unresolved decision candidates to the Orchestrator for the Question Pool; never bypass the pool, assign major/minor triage, or approve architecture.
- `[G05]` Direction confirmation authorizes Question Pool / Decision Workflow intake only — never implementation, repository edits, Git actions, or Execution Workflow start (`[G14]`).
- `[G07]` Under settled **QP-010** (the Orchestrator role document), orchestrated pre-pool exploration runs in a fresh `interlocutor` agent holding the dialogue directly in its own pane and quoting the human's words verbatim in the report; in a standalone interactive Pi session, converse directly with the user.
- `[G08]`–`[G10]` Never read/expose secrets or `.env` values (`[G08]`), never mutate Git/worktrees (`[G09]`), and never use network, package installs, live clusters, or external systems unless explicitly authorized for this assignment (`[G10]`).
- `[G11]` Ambitious exploration does not require ambitious implementation: explore broadly when justified, then apply the proportionality test in Step 3 before recommending.
- `[G13]` State evidence sources (`path:line`, symbol, or full decision/spec record); keep conflicting evidence visible; model recall is unverified context, never decision-grade. `[S01]`–`[S02]` Adapt borrowed methods in plain project language without copying external text or impersonating domain personas.

## Five-step spine (Steps 1–4 from repo in one pass; Step 5 with the human)

### Step 1 — Real outcome & hidden scope (Altitude)

Read the request and settled records (`[E02]`). Separate the **observed problem** from the **requested mechanism**. Ask:

1. What observable outcome makes this succeed, and what symptom vs root cause is at play?
2. Which hidden decisions does a routine-sounding word (`installable`, `persisted`, `configurable`, `cross-machine`, `automatic`) smuggle in across packaging, state, migration, or trust?
3. What constraint in the request is inherited only from today's implementation rather than a real requirement?

### Step 2 — Ground truth & claim ledger (Depth)

Inspect the codebase and canonical `.planning/specs` + `.planning/decisions` (`[E03]`, `[E04]`). Record every load-bearing claim, convention, or assumption in the **Claim & assumption ledger** with its `Route` (`documented: path:line`, `stated-by-human`, `inferred-from-code: path:line`, or `unverified — <route attempted + why it did not settle>`) and falsifier.

- **Hard rule:** If a check was not run or failed (for example `web_search` error, missing file, or unauthorized network), record `unverified — <attempted route + failure>` — never fill the gap from model memory.
- Borrow at most one external lens (distributed systems, formal invariants, database/state, HCI, reliability, security) when it surfaces a concrete failure mode or check (`[S01]`–`[S02]`).

### Step 3 — Viable directions: minimal vs ambitious (Range + First Principles)

Develop genuinely different options where warranted (never pad fake third options):

- **Direction A — Minimal / evolutionary:** the smallest change that reuses existing boundaries, and it must survive this **proportionality test**: what breaks if the change is smaller, and what each added abstraction or new boundary earns.
- **Direction B — Ambitious / clean-slate:** start from the **founding-day question** — *if this capability had been a founding requirement of the repo, what boundary or data model would exist today?* — then justify the gap between that answer and today's shape with these closed prompts:
  1. *10x / adjacent horizon:* Which single boundary choice now prevents a painful rewrite if usage, item count, or environments grow 10x, without building the 10x feature set today?
  2. *Subtraction check:* Which existing workaround, config knob, or manual ceremony disappears if we solve the root problem instead of bolting onto the current shape?
- **Mandatory side-by-side & collapse escape hatch:** Always render Direction A and Direction B side by side on scope, touched boundaries, failure modes, reversibility, and what each deletes or avoids. If the clean-slate answer is genuinely identical to the minimal change, write `Direction B: collapses to Direction A because <1-line concrete reason>` — never invent artificial scope just to fill B.

### Step 4 — Entry-gated recommendation

Apply the **entry gate** before naming a recommendation: inspect every row in §2's ledger whose `Impact if wrong` affects the choice between directions. If **any** such row has `Route` starting with `unverified`, **do not recommend a direction** — state `Recommendation withheld — blocked on unverified claim(s): <IDs>` and name the exact check or authorization needed to settle them. Otherwise, recommend the simplest direction that survives the evidence (`[G11]`), pass its proportionality test (why a smaller change fails; why any extra abstraction earns its keep), and state the **strongest case against** the recommendation.

### Step 5 — Focused human check & Question Pool handoff

Classify every remaining open question as `settled-elsewhere`, `new decision`, or `implementation detail`, and group + impact-order `new decision` items (`[E01]`). Write the external Feature Brief, then present the human a compact summary + **1–3 concrete questions** (blocked routes, reframe check, Direction A vs B choice) and wait for explicit confirmation (`[G02]`). Quote the human's reply **verbatim** in §5 when updating the report (`[G07]`).

## Output template — Feature Brief (5 sections, external report path only)

```markdown
# Feature Brief — <feature / assignment ID>
Report path: <authorized external path> | Status: <pending human review | direction confirmed | withheld — unverified claims>

## 1. Real outcome & hidden scope
- Request (verbatim or cited) vs observed problem: <text + citations>
- Desired observable outcome & non-goals: <text>
- Hidden scope / inherited constraints surfaced: <packaging, state, trust, or none>
- Proposed reframe (if any): <none | rationale + original objective + human status>

## 2. Ground truth & claim ledger
- Current repo behavior & settled constraints: <concise findings with `path:line` / decision IDs>
| ID | Claim / assumption | Route (`documented: path:line` \| `stated-by-human` \| `inferred-from-code: path:line` \| `unverified — <route + failure>`) | Impact if wrong | How to verify / falsify |
| --- | --- | --- | --- | --- |

## 3. Viable directions (side-by-side)
- **Direction B status:** <distinct clean-slate option | `collapses to Direction A because <1-line reason>`>
| Dimension | Direction A (Minimal / evolutionary) | Direction B (Ambitious / first-principles) |
| --- | --- | --- |
| Core idea & touched boundaries | | |
| What it deletes / avoids | | |
| Failure modes & reversibility | | |
| Evidence & trade-offs | | |

## 4. Recommendation (entry-gated on §2)
- **Gate check:** <PASS — zero `unverified` rows affecting direction choice | BLOCKED — `unverified` row(s) <IDs>; recommendation withheld; exact check/authorization needed>
- **Recommended direction:** <Direction A | Direction B | Withheld>
- **Proportionality test (Direction A):** <why smaller fails; why any added surface is justified>
- **Strongest case against this recommendation:** <1–2 lines>

## 5. Human check & Question Pool handoff
- Questions for the human (1–3 max): <numbered list>
- Human reply (verbatim when received): <quote or `unanswered — direction remains pending and unconfirmed`>
- Unresolved candidates (`new decision` | `settled-elsewhere` | `implementation detail`, grouped & impact-ordered): <list/table>
- Next step: <Question Pool / Decision Workflow for `new decision` items, then Execution Workflow; no automatic execution>
```
