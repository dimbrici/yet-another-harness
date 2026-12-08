#!/usr/bin/env python3
"""Write the target framework layout as stub files, so uml-viewer can draw the design.

The stubs are a design model, not the port: each one carries only the front matter, the section
headings and the references the real file is meant to have. One table below is the whole design;
DESIGN.md explains it. Usage: python3 target_model.py OUT_DIR
"""

import os
import shutil
import sys

PORTABLE, HARNESS = "portable", "harness"  # metadata.scope: knows nothing of the harness / uses it

# skill name -> (scope, sections, skills it uses, files folded into the directory)
SKILLS = {
    # --- portable: any agent could load these outside this repository ----------------------
    "code-factory": (PORTABLE, ["First Make it Work", "Then Make it Right", "Practice"], [],
                     ["references/redesign-from-first-principles.md",
                      "references/subtract-before-you-add.md",
                      "references/test-behavior-not-implementation.md",
                      "references/anti-overengineering.md",
                      "LOCAL.md", "PROVENANCE.md"]),
    "measure-code": (PORTABLE, ["crapper", "dryer", "mutator", "Snapshots in .metrics", "Thresholds"],
                     ["code-factory"], []),
    "review-structure": (PORTABLE, ["Diff mode", "Discover mode", "Boundaries mode", "Report"],
                         ["code-factory", "measure-code"], ["references/", "evals/"]),
    "refactor-code": (PORTABLE, ["Pre-flight", "Loop", "Catalog"],
                      ["code-factory", "measure-code"], ["references/"]),
    "sketch-design": (PORTABLE, ["Map", "What-if", "Sketch", "Overlay"],
                      ["code-factory", "measure-code"], ["md_uml.py", "policy.example.json"]),
    "explore-feature": (PORTABLE, ["Explore", "Brief"], [], []),
    "write-pr": (PORTABLE, ["Body", "No tool attribution"], [], []),

    # --- harness: know roles, ledger, markers, briefs -----------------------------------------
    "house-rules": (HARNESS, ["Authorization", "Risk", "Evidence", "Callbacks and markers",
                              "Ledger and states", "Classify and route",
                              "Never block on the human"],
                    ["code-factory"], []),
    "settle-question": (HARNESS, ["Question pool", "Research lane", "Major lane", "Minor lane",
                                  "Conformance", "Batch", "Markers"],
                        ["house-rules", "explore-feature", "sketch-design"], ["templates/"]),
    "deliver-task": (HARNESS, ["Plan", "Start", "Review", "Fix", "Finish", "Refactor variant",
                               "Markers"],
                     ["house-rules", "code-factory", "measure-code", "review-structure",
                      "refactor-code", "sketch-design", "write-pr"],
                     ["templates/plan-brief.md", "templates/task-brief.md",
                      "templates/review-brief.md", "templates/fix-brief.md",
                      "templates/brief-rules.md"]),
}

# role card -> (routing role id, skills it loads, with the section that applies)
ROLES = {
    "orchestrator": (None, ["house-rules", "settle-question", "deliver-task",
                            "code-factory  # Practice"]),
    "planner": ("planning", ["deliver-task  # Plan", "code-factory  # Sequence work",
                             "review-structure  # Discover mode", "sketch-design"]),
    "executor": ("implementation", ["deliver-task  # Start, Fix", "code-factory",
                                    "measure-code", "refactor-code"]),
    "reviewer": ("reviewer", ["deliver-task  # Review", "code-factory  # Then Make it Right",
                              "measure-code", "review-structure  # Diff mode"]),
    "architect": ("architect", ["settle-question", "deliver-task  # Refactor variant",
                                "code-factory  # Architecture",
                                "review-structure  # Boundaries mode", "sketch-design"]),
    "interlocutor": ("interlocutor", ["settle-question  # Major lane", "explore-feature",
                                      "sketch-design"]),
    "deliberation": ("deliberation", ["settle-question  # Minor lane"]),
    "researcher": ("research", ["settle-question  # Research lane"]),
}

HELPERS = {
    "start-agent.sh": ["models.yaml", "routing_lookup.py", "resolve_skills.py"],
    "resolve_skills.py": [r + ".md" for r in ROLES],  # role card -> SKILL.md paths for the launch
    "routing_lookup.py": ["models.yaml"],
    "check_scope.py": [],      # pre-commit: a file may use only its own or an inner ring
    "relay-lib.sh": [],
    "relay-template.sh": ["relay-lib.sh"],
    "herdr-usage.md": ["relay-lib.sh", "relay-template.sh"],
}


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def main(out):
    fw = os.path.join(out, "framework")
    shutil.rmtree(fw, ignore_errors=True)
    for name, (scope, sections, uses, extra) in SKILLS.items():
        body = ["---", "name: " + name, "metadata:", "  scope: " + scope, "---", "", "# " + name, ""]
        body += ["## " + s + "\n" for s in sections]
        body += ["## Uses", ""] + ["- `%s`" % u for u in uses]
        d = os.path.join(fw, "skills", name)
        write(os.path.join(d, "SKILL.md"), "\n".join(body) + "\n")
        for f in extra:
            write(os.path.join(d, f if not f.endswith("/") else f + "index.md"), "stub\n")
    for name, (route, skills) in ROLES.items():
        body = ["---", "role: " + (route or "control-plane"), "skills:"] + ["  - " + s for s in skills]
        body += ["---", "", "# " + name.title(), "", "## Authority", "", "## Markers", ""]
        write(os.path.join(fw, "roles", name + ".md"), "\n".join(body) + "\n")
    write(os.path.join(fw, "roles", "models.yaml"),
          "".join("%s:\n  provider: x\n  model: y\n  thinking: high\n" % r
                  for r, _ in ROLES.values() if r))
    for name, refs in HELPERS.items():
        write(os.path.join(fw, "helpers", name), "".join("# uses %s\n" % r for r in refs))


if __name__ == "__main__":
    main(sys.argv[1])
