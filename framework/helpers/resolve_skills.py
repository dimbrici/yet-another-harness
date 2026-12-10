#!/usr/bin/env python3
"""Resolve an orchestrator role to the SKILL.md paths bound in its role card.

This is the single implementation of the role-to-skills binding rule, shared by
the shell launcher and the orchestrator's dispatch tool:

    resolve_skills.py <roles-dir> <skills-dir> <role>     print one SKILL.md path per line
    resolve_skills.py <roles-dir> <skills-dir> --roles    print declared role ids, sorted

Each role card is a Markdown file in <roles-dir> with YAML front matter declaring
`role:` and a `skills:` list (entries may carry `# section` comments). Non-role
Markdown files without `role:` front matter are ignored.

Exit 2 on any problem: missing directory, unknown or duplicated role, empty
skills list, invalid skill id, or missing SKILL.md file. There is no fallback.
"""

import os
import re
import sys

USAGE = "usage: resolve_skills.py <roles-dir> <skills-dir> <role|--roles>"
SKILL_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def die(message):
    sys.stderr.write(f"resolve_skills: {message}\n")
    raise SystemExit(2)


def front_matter(text):
    m = re.match(r"^---\n(.*?)\n---(?:\n|$)", text, re.DOTALL)
    return m.group(1) if m else ""


def parse_card(text):
    """Return (role_id, [skill_id, ...]) from front matter, or (None, [])."""
    fm = front_matter(text)
    if not fm:
        return None, []

    role_match = re.search(r"^role:\s*(\S.*)$", fm, re.MULTILINE)
    if not role_match:
        return None, []
    role = re.sub(r"\s+#.*$", "", role_match.group(1)).strip().strip("'\"")
    if not role:
        return None, []

    skills = []
    list_match = re.search(r"^skills:\s*\n((?:[ \t]+-[ \t]+.*\n?)+)", fm + "\n", re.MULTILINE)
    if list_match:
        for line in list_match.group(1).splitlines():
            stripped = line.strip()
            if not stripped.startswith("-"):
                continue
            item = stripped[1:].strip()
            item = re.sub(r"\s+#.*$", "", item).strip()
            item = item.split("#", 1)[0].strip().strip("'\"")
            if item:
                skills.append(item)

    return role, skills


def load_role_cards(roles_dir):
    if not os.path.isdir(roles_dir):
        die(f"roles directory not found: {roles_dir}")

    cards = {}
    for entry in sorted(os.listdir(roles_dir)):
        if not entry.endswith(".md"):
            continue
        path = os.path.join(roles_dir, entry)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8") as handle:
                text = handle.read()
        except OSError as exc:
            die(f"cannot read {path}: {exc}")

        role, skills = parse_card(text)
        if role is None:
            continue
        if role in cards:
            prev_path, _ = cards[role]
            die(f"multiple role cards declare role '{role}': {prev_path} and {path}")
        cards[role] = (path, skills)

    return cards


def resolve_paths(skills_dir, role, card_path, skill_ids):
    if not os.path.isdir(skills_dir):
        die(f"skills directory not found: {skills_dir}")
    if not skill_ids:
        die(f"role '{role}' ({card_path}) declares no skills")

    seen = set()
    resolved = []
    for skill_id in skill_ids:
        if not SKILL_ID_RE.match(skill_id):
            die(f"role '{role}' ({card_path}) has invalid skill id {skill_id!r}")
        if skill_id in seen:
            continue
        seen.add(skill_id)
        skill_file = os.path.abspath(os.path.join(skills_dir, skill_id, "SKILL.md"))
        if not os.path.isfile(skill_file):
            die(f"role '{role}' references missing skill '{skill_id}' (expected {skill_file})")
        resolved.append(skill_file)

    return resolved


def main(argv):
    if len(argv) != 4:
        sys.stderr.write(USAGE + "\n")
        return 2

    roles_dir, skills_dir, wanted = argv[1], argv[2], argv[3]
    cards = load_role_cards(roles_dir)

    if wanted == "--roles":
        for role in sorted(cards):
            print(role)
        return 0

    if wanted not in cards:
        available = ", ".join(sorted(cards)) or "(none)"
        die(f"no role card declares role '{wanted}' in {roles_dir} (declared: {available})")

    card_path, skill_ids = cards[wanted]
    for skill_path in resolve_paths(skills_dir, wanted, card_path, skill_ids):
        print(skill_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
