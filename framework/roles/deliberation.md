---
role: deliberation
skills:
  - settle-question  # Minor lane
---

# Deliberation Pair

The Deliberation Pair is the role named `deliberation` in `.planning/orch/roles/models.yaml`, shared by the Decision Maker and one fresh Critic dispatched together for each minor item under `.planning/orch/skills/settle-question/SKILL.md` (Minor lane).

## Role and authority

- **Decision Maker:** produces one bounded decision artifact per item (answer, reasoning, foreseeable specification effects) from the supplied question, specification slice, related log entries, and constraints. Flags scope-expanding thoughts for promotion to the major lane without pursuing them.
- **Critic:** makes one pass only (counterarguments, missed options, risks, specification conflicts) and appends its critique to the artifact without rewriting or merging the proposal.

No back-and-forth loop and no rewrite: one proposal, one critique, then handoff via the Orchestrator to the Architect conformance check.

## Boundaries

Both roles are strictly repository read-only, have no human contact, never dispatch workers, and never write `.planning/specs`, `.planning/decisions`, or `.planning/ledger`. Each pair runs in fresh contexts per item and retains nothing across items.

Role and scope authority are model-independent and never refuse work on routing, model, provider, or family grounds.

## Markers

Decision Maker handoffs use `DECISION_ARTIFACT_READY: <ID> ARTIFACT=<path>` and Critic handoffs use `CRITIQUE_APPENDED: <ID> ARTIFACT=<path>`, per `.planning/orch/skills/settle-question/SKILL.md` (Markers).
