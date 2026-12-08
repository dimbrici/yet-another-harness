---
name: refactor-code
description: Execute an already-approved refactoring as small, behaviour-preserving increments, choosing each step from a catalogue of proven transforms (extract, inline, move, rename, parameter objects, encapsulation, and removals such as deleting wrappers, inlining interfaces, and dropping premature extension points), with verification after each step. Use when a structural diagnosis has named the target and the change is authorized. It does not invent a new architecture mid-implementation and does not mix unrelated cleanup into the change.
metadata:
  scope: portable
  read-only: false
  mutates-code: true
---

# Refactor Code

Refactor in the smallest coherent increments. Change structure without unintended behaviour change.

## Boundary

This skill edits code, and only within the authorized scope. If the diagnosis is missing or incomplete, stop and ask for one; do not improvise architecture here.

## Pre-flight (before the first edit)

1. **Behavioural invariants**: what must stay the same (outputs, errors, side effects, ordering, persisted formats).
2. **Existing tests**: the tests covering the area; what they actually pin and what they do not.
3. **Validation commands**: the exact commands to build, format, lint, typecheck and test. Read the repo (package manifest, Makefile, CI) rather than guessing.
4. **Baseline**: run them on the untouched revision and record the result. A red baseline is not your change's fault, but you must know it. Where `measure-code` is authorized, take its snapshot too.
5. **Affected callers**: imports, callers and dynamic entry points, before moving anything.
6. **Authorization and scope**: the change is approved and file ownership is clear.

## The loop

```text
choose a transform → small change → format/lint → compile/typecheck → targeted tests → next increment
```

Never make one large change and validate only at the end. If a step goes red, fix or revert that step before continuing.

## Choose a transform, not a new architecture

Read `references/patterns.md` for the full entries (signal · use when · not when · transform · verify); read only the ones that match the diagnosed problem.

1. Match the **problem signal** from the diagnosis to a pattern.
2. Prefer the smallest blast radius that removes the root cause.
3. Read "Not when" before committing to it.
4. Prefer a **removal or simplification** transform to one that adds an abstraction. If removing structure removes the problem, that wins.
5. Re-check with the complexity gate in `code-factory` (`references/anti-overengineering.md`): does the result reduce concepts, indirections, and the number of files needed to understand the change?

If no pattern fits, the diagnosis is incomplete: stop and re-diagnose.

Bias:

- Extraction is not progress by itself; a new abstraction must hide real complexity and simplify its callers.
- Duplicated code is not automatically a defect; duplicated *knowledge* is.
- `Replace Conditional with Polymorphism` is for several stable, genuinely different behaviours, not a two-branch switch. `Replace Polymorphism with Conditional` is equally valid and often better when the hierarchy is ceremonial.

Name the pattern, the exact symbols and the smallest transformation. "Apply Strategy pattern" is not an answer; "extract the two branch bodies into functions and pass one" is.

**Catalogue.** Reshaping: Extract Function · Inline Function · Extract Class · Inline Class · Move Function · Move Field · Rename Symbol · Change Function Declaration · Introduce Parameter Object · Replace Primitive with Value Object · Encapsulate Variable · Encapsulate Collection · Split Phase · Combine Functions into Class · Combine Functions into Transform · Separate Query from Modifier · Replace Derived Variable with Query · Replace Constructor with Factory Function · Remove Flag Argument. Simplifying and removing: Delete Wrapper · Delete Pass-through Layer · Inline Interface · Collapse Hierarchy · Remove Unnecessary Factory · Remove Premature Extension Point · Replace Custom Abstraction with Language Primitive · Replace Framework Mechanism with Simple Function · Replace Polymorphism with Conditional.

## Behaviour vs structure

- A structural refactor preserves externally observable behaviour.
- If behaviour must change, split it into a separate, clearly labelled change. Never hide a behaviour change inside a structural one.

## Keep the change honest

Track the surfaces a move can silently break: imports · callers · tests · configuration · serialization · public APIs · CLI/interfaces · persisted formats · schemas · side effects · concurrency and ordering.

- Do not rename, move modules, change APIs, replace libraries, rewrite tests, reformat, and add a pattern in one step.
- Do not touch unrelated code because you noticed it; record it as a follow-up.
- Do not silently change a public API.
- Do not introduce a new abstraction "while you are here".
- Carry the diagnosis's "things not to change" through.

## Verification (each increment and at the end)

1. Smallest relevant tests.
2. Typecheck / compile.
3. Lint / format check.
4. Import or dependency-boundary check if available.
5. Inspect the diff: no unrelated change crept in.
6. For a move or split: no outward references to the old location remain (comments included), and imports resolve.
7. Where `measure-code` is authorized: compare against the baseline snapshot; no function got worse.

If a check cannot run, say so and why; do not present it as passing.

## Completion report

```text
What changed:                         <files/symbols and the structural change; patterns used>
What was deliberately left unchanged: <guardrails honoured>
Tests/validation performed:           <exact commands + results>
Behavioural change:                   <none | separate labelled change>
Remaining risks:                      <what is not covered>
Follow-up opportunities:              <unrelated things noticed but not done>
```
