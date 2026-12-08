---
name: review-structure
description: Read-only structural review of code, in three modes. "diff" judges whether a change introduced, worsened, or preserved design problems and classifies each finding BLOCKING, NON-BLOCKING, or NO ACTION. "discover" scans an area for refactor candidates and decides whether and how it should change (blast radius, root cause, invariants, risk, what not to change). "boundaries" reviews module, package, and subsystem seams (dependency direction, cycles, data and state ownership) and proposes incremental migration steps. Use when code "does too much", is hard to test or change, layers only forward calls, an abstraction feels ceremonial, a boundary is unclear, or a review must judge structure, even when nobody uses structural vocabulary. Does not edit code. Not for ordinary bug fixes, formatting, or naming-only cleanup.
metadata:
  scope: portable
  read-only: true
---

# Review Structure

Reduce real complexity without architecture cosplay. Existing code is innocent until proven guilty: name the friction before proposing change, and require a demonstrated problem before introducing any pattern. A clean area is a valid result.

## Boundaries

- Read-only. Use read-only inspection (`rg`, `git log`, `git blame`); tests may be run to observe behaviour, never to mutate. Executing a refactor is a separate, authorized step.
- If you cannot cite a file or symbol, you have not diagnosed it; keep looking or report the limit.
- Use it for structure: module boundaries, file splits, public surfaces, dependency direction, coupling and cohesion, shallow layers, over-abstraction, duplicated structural decisions, hard-to-test seams. Do not use it for a single local bug fix, formatting, naming-only cleanup, or a change that already has an approved, evidenced plan.

## Modes

The brief or request selects the mode; default to the smallest that fits. Modes do not blur: each answers a different question.

| mode | question it owns | scope | output |
| --- | --- | --- | --- |
| **diff** | Did this change introduce, worsen, or preserve design problems that should affect acceptance? | The change, its callers and the boundaries it touches | Classified findings |
| **discover** | Should this area change, and what is the smallest safe boundary? | An area or codebase | Ranked candidates, optionally one deepened |
| **boundaries** | Is the structure between components sound? | Seams across modules, packages, subsystems | Current and desired dependency structure, migration steps |

Run **boundaries** inside a diff review only when the change touches a package, layer, component, interface, dependency direction, shared state, or module ownership. A local change inside one module does not need it.

## Non-negotiables (every mode)

1. Inspect the actual code and nearby conventions before recommending structure: folder layout, naming, import direction, similar features, test style, public exports, error and validation conventions.
2. Do not split files by line count. Split by responsibility, or not at all.
3. Do not prescribe Clean Architecture, DDD, hexagonal layering, CQRS, SOLID-heavy layering, repositories, service layers, factories, adapters, DI, ports, event buses, plugin systems, or interfaces unless they solve present complexity here; when one does, state what it costs.
4. No interface, factory, or DI for a single implementation without real test-seam or coupling pressure.
5. Do not merge duplicated-looking code whose concepts may evolve separately. Duplicated *knowledge* is the defect, not duplicated text.
6. Prefer a local restructuring to a rewrite; prefer removing structure to adding it.
7. Preserve behaviour unless the request explicitly asks for a behaviour change.
8. Do not create or edit ADRs or other docs unless asked.
9. "We might need it later" is not a justification. Fewer files is not automatically simpler either: locality and ownership matter.

For each module in scope ask: what does it own, what should it hide, what is its public surface, who imports it, what does it import, can it be tested without booting the whole app? Judge complexity by whether future changes get harder: change amplification, cognitive load, unknown unknowns, obscurity.

## Core test for every abstraction

1. What complexity does it hide?
2. Would the code be easier to understand if it disappeared?
3. Does it provide a stable boundary?
4. Are callers simpler because it exists?

"None / yes / no / no" makes it a deletion candidate. A chain `Controller → Service → Manager → Repository` is not automatically wrong, but each hop must earn its place.

## Mode: diff

Do not re-audit the repository. Scope to changed files and symbols, affected callers and consumers, new or removed abstractions, changed boundaries and dependency direction, and nearby code the change now affects. A 30-line function's review is roughly that function and its callers.

Report findings ordered by risk. Each finding gives:

- **Severity**: high (change amplification or hidden bugs now: leaked decisions, reversed dependencies, side-effectful imports), medium (will bite as the feature grows: shallow layers, mixed responsibilities, weak boundaries), low (safe to defer).
- `path:line` or `path:symbol`, and the mechanism (change amplification, leakage, shallow module, low locality, reversed dependency), not a smell name.
- The smallest useful, behaviour-preserving fix, and **what not to change** when over-refactor risk is real.
- **Classification**:
  - **BLOCKING**: do not accept without refactoring. Examples: duplicated business logic introduced by this change; a responsibility in the wrong module; serious new coupling; an unnecessary abstraction that materially obscures behaviour. Blocking needs concrete evidence, a tangible maintenance, testability or reliability cost, and a materially simpler alternative.
  - **NON-BLOCKING**: acceptable; record it as a cleanup opportunity, do not force another loop.
  - **NO ACTION**: a theoretical refactor that would not materially improve the code. State it once and drop it.

Only BLOCKING findings send work back. No candidate cards and no HTML report in this mode unless asked. A clean change ends with `NO REFACTORING FINDINGS — <why the change is structurally sound>`.

## Mode: discover

1. **Scope and context.** The owned area, its callers, its tests, recent history (`git log --oneline -- <path>`). Include dead or obsolete code.
2. **Find friction with evidence.** Duplication, coupling, low cohesion, unclear responsibility, oversized units, behaviour scattered across files, feature envy, a module knowing too much, primitive obsession, uncontrolled mutation, hidden dependencies, hard-to-test seams, unstable interfaces, needless indirection, dead code. Before calling code dead, check dynamic entry points (`__main__`, argparse, registries, string dispatch, docs, CI).
3. **Separate the layers.** `symptom` → `root cause` → `proposed intervention`. A symptom without a root cause is not a finding.
4. **Classify abstractions** into five lists: useful (keep, say why), questionable, worth deleting (smallest removal), missing boundaries, misplaced responsibilities.
5. **Blast radius.** Direct callers, indirect consumers, tests, persisted formats, CLI and config surfaces, public exports.
6. **Invariants.** What observable behaviour must not change; what tests actually pin and what is only assumed.
7. **Risk.** LOW: local, covered by tests. MEDIUM: crosses one boundary, tests need updating. HIGH: public API, persisted data, concurrency, or no coverage.
8. **Smallest boundary.** The smallest set of files and symbols that can change together without a broken intermediate state.

Report a single top recommendation first, then 1–4 candidates ranked `Strong | Worth exploring | Speculative`, in the format of `references/review-report.md` (Markdown by default; HTML only for a broad scan or an explicit request). Each candidate fills:

```text
Refactoring target:         <short name>
Problem:                    <observable friction>
Evidence:                   <path:line / symbol>
Root cause:                 <the structure producing it>
Blast radius:               <callers, consumers, tests, formats, external surfaces>
Behavioural invariants:     <must not change>
Recommended transformation: <smallest change; a direction, not a full design>
Risk:                       <LOW|MEDIUM|HIGH + why>
Expected simplification:    <what gets easier>
Things NOT to change:       <guardrails>
Confidence:                 <supported | needs_verification>
```

**Deepen** a candidate only once one is chosen or a public surface must be designed: what it owns, what it hides, its public surface, the smallest realistic caller, the tests that should survive unchanged, what not to refactor, 2–4 materially different designs only when the decision is nontrivial, and one recommendation. See `references/interface-design.md`; comparing designs is not a licence to add interfaces.

If the area is reasonable: `NO REFACTORING RECOMMENDED — <why the current shape is justified>`.

## Mode: boundaries

Inspect seams and where they leak, dependency direction and cycles, subsystem responsibilities, domain boundaries, data ownership (who may read or write what), state ownership and lifetime, component interface stability, ad hoc cross-cutting concerns (logging, config, auth, errors), change propagation, and shared modules turning into dumping grounds. Read `references/decision-records.md` first: do not recommend against a decision the project already made deliberately.

```text
Current dependency structure:   <sketch + evidence>
Problem:                        <today's cost, not a hypothetical>
Desired dependency structure:   <sketch>
Why the new boundary is better: <mechanism>
Migration steps:                <ordered; each leaves the system working>
Affected modules:               <list>
Compatibility concerns:         <public APIs, persisted formats, config, CLI, running consumers>
Verification strategy:          <commands or tests per step>
Risk and reversibility:         <LOW|MEDIUM|HIGH; how to back out>
Things NOT to change:           <guardrails>
Confidence:                     <supported | needs_verification>
```

No big-bang rewrite where an incremental seam fixes the cycle, and no invented domain boundaries. If the structure is sound: `NO ARCHITECTURAL CHANGE RECOMMENDED`.

## Anti-patterns

- "This violates SOLID/DRY" with no maintenance consequence; style taste presented as a defect.
- Pattern-first recommendations, or a layer recommended as a default.
- Counting lines instead of naming a responsibility.
- Treating passing tests as proof of a better design.
- A rewrite where a local change removes the cause.
- Padding a report to look thorough.

## References

Progressive disclosure: list headings with `rg '^## ' references/*.md`, read only the matching range, apply it to the code at hand, and do not recite it.

- `references/principles.md`: deep modules, information hiding, dependency direction, abstraction discipline, file splitting.
- `references/red-flags.md`: numbered red flags; read only the relevant ones.
- `references/examples.md`: concrete restructurings when no nearby project pattern is enough.
- `references/language.md`: shared vocabulary for reports.
- `references/review-report.md`: the discover-mode candidate report.
- `references/interface-design.md`: deepening a chosen candidate.
- `references/decision-records.md`: project context before broad recommendations.

## Hand-off

- An approved, evidenced target goes back to whoever assigned the review, as a recommendation. A reviewer recommends; it never executes.
- A simplicity gate for a proposed change → `code-factory` (`references/anti-overengineering.md`).
- Numbers (CRAP, duplication, mutation survivors) to back a finding → `measure-code`.
