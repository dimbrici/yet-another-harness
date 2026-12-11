# Provenance

Vendored from:

- Source: <https://github.com/unclebob/ub-mode>
- Path: `SKILL.md`, `LICENSE`
- Commit: 3da62bf3fcfd2034de41f30d920d2739e566171f (2026-11-02)
- License: MIT (see `LICENSE` beside this file)
- Vendored: 2026-12-07, by explicit human request.

Local changes to `SKILL.md`:

- Front matter: `name` is `code-factory`, the slash-command trigger names `/code-factory`, and
  `metadata.scope: portable` is added.
- The body's top-level title reads `craft-mode`.
- A section after the marker `<!-- Local addition below; not upstream. -->` points to `LOCAL.md`
  and `references/`, and sets the branch-naming rule (Name the Branch).
- A `markdownlint-disable MD025` comment right after the front matter, because the upstream body
  uses several top-level headings, and a blank line before the first list (the markdownlint fixer).

Apart from that title, the upstream body between the front matter and that marker is unchanged.
To take an upstream update, diff upstream `SKILL.md` against that span.

Local files, not upstream:

- `LOCAL.md` — where this framework's authority rules override Practice.
- `references/redesign-from-first-principles.md`, `references/subtract-before-you-add.md`,
  `references/test-behavior-not-implementation.md` — adapted from cursor/plugins `pstack`
  (`principle-*` skills, adapted 2026-11-30; source URL at the top of each file).
- `references/anti-overengineering.md` — this repository's former `anti-overengineering` skill.
- `references/read-your-diff.md`, `references/language-checks.md`, `references/migrations.md` —
  written in our own words from the ideas of `@firstpick/pi-skill-code-quality` 0.2.0
  (<https://github.com/Firstp1ck/pi-coding-agent-forge>, `pi-skill-code-quality`, MIT,
  © 2026 Firstpick), which this skill replaces. No text is copied; its scanner is not carried
  over, because crapper, dryer and mutator cover measurement here.

Companion tools the skill names but this repository does not vendor:
crapper, dryer and mutator (sources in `measure-code`), and uml-viewer.
