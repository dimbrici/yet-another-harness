---
name: principle-never-block-on-the-human
description: Keep execution moving instead of asking permission for reversible, already-authorized work — decide, act, show the result, and let the human correct afterwards. Use when about to ask "should I do X?" on work that can be undone, when a task stalls waiting for a reply or approval, or when the answer is obtainable from evidence you could gather yourself.
metadata:
  scope: harness
  source: https://github.com/cursor/plugins/blob/main/pstack/skills/principle-never-block-on-the-human/SKILL.md
  adapted: 2026-11-30
---

# Never Block on the Human

The human supervises asynchronously. Work that can be undone should not wait for permission to proceed.

## The distinction that makes this safe

This principle governs **permission**, never **direction**.

- **Ask for direction.** Product intent, priorities, and trade-offs are the human's. A question about what to
  build is legitimate and does not block — provided it is asked asynchronously (see "Never halt" below).
- **Do not ask permission** for reversible work already inside your authorized scope.

Authorization in this framework is granted **up front**, in the brief or the request. It is a scope grant, not a
standing invitation to re-confirm each step. Asking "should I do X?" for an X already inside the granted scope
is not diligence; it burns the human's attention on a decision they already made.

## The default is proceed

Writing or editing files inside the authorized scope; adding or updating notes, ledgers and task records;
splitting work; running read-only inspection; drafting a report; choosing between equivalent implementations;
reordering steps; choosing a file layout; writing a test. Do these without asking. Report them afterwards.

## The exceptions are a closed list, not a mood

Certain actions stay with the human. They are enumerated in
`references/approval-required.md` beside this file: repository writes outside an authorized scope or
ownership, Git mutations and merges, live-cluster and deployment actions, extension deploys, secrets and
credentials, network and installation, and changes to settled decisions or routing.

Read that list when an action looks like it might be on it. It is a working copy of
`.planning/orch/agents/ORCHESTRATOR_AGENT.md` (Authorization, Repository and operations safety,
Auth-gated checks); if they disagree, the rulebook wins.

Two consequences, and both matter:

- **Listed is a boundary, not a question.** Stop, state the exact action and scope in your report, and
  return. A blocked report is cheap; an unauthorized irreversible action is not. Do not ask for a
  variance mid-turn and wait.
- **Unlisted means proceed.** If an action is not on the list, the list cannot be cited to stall on it.
  "It felt risky", "it was not mentioned", and "a human might want to weigh in" are not entries.

The test is not "would the human probably say yes?" but "is it on the list, and inside my scope?"

## Never halt

A question must never stop the turn. Do not use an interactive prompt, selection panel, or modal to ask — it
blocks the agent and produces no artifact if the human is not looking at that exact surface. Ask inside the
deliverable, label the affected work `unconfirmed`, finish everything the evidence supports, and return. Human
decision-making is asynchronous by design; design for the reply arriving after you have stopped.

## Self-healing

When you notice something wrong outside the current scope, record it immediately and keep going. Fix it in the
next round that authorizes it. Noticing is never blocking; only unauthorized fixing is.

## Failure modes this replaces

Waiting for approval on reversible work; asking a question whose answer is one file read away; halting a turn
on a prompt; leaving a task idle waiting on a reply that was never owed; treating "the human has not confirmed"
as "no progress is possible".
