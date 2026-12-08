#!/usr/bin/env python3
"""Draw a uml-viewer IR as a Mermaid flowchart, for a PR body or any Markdown page.

GitHub renders ```mermaid blocks but not the interactive viewer page, so this draws the
diagram from the scan's own IR JSON and keeps only the part of the structure a change
touches. It prints one fenced ```mermaid block to stdout.

Usage:
  ir_to_mermaid.py IR.json [--focus PATH ...] [--base-ir BASE.json] [--policy P.json] [--max-nodes N]

  --focus      repository-relative files or folders (typically `git diff --name-only BASE...HEAD`).
               A path with extra leading folders matches on its suffix, so a repository path
               matches an IR scanned from a sub-folder. No --focus draws every module.
  --base-ir    IR of the base revision. Head edges absent from it are labelled |new|; base edges
               gone from head are dashed and labelled |removed|; focused modules only the base
               has are drawn with a dashed grey border.
  --policy     levels to check (inner first) instead of the ones stored in the IR.
  --max-nodes  node budget (default 25). Neighbour-only nodes are dropped first, and the
               diagram then carries a `%% n neighbours omitted` comment.

Edges that break the dependency rule (a component at a lower index depends on one at a
higher index) are drawn as `-.->|violates|` in red.

Example pipeline, from the repository root:

  python3 framework/skills/sketch-design/md_uml.py framework --uml-viewer UV \\
      --policy P.json --out /tmp/h.html --ir /tmp/head.json
  git worktree add /tmp/basewt origin/main
  python3 framework/skills/sketch-design/md_uml.py /tmp/basewt/framework --uml-viewer UV \\
      --policy P.json --out /tmp/b.html --ir /tmp/base.json
  git worktree remove --force /tmp/basewt
  python3 framework/skills/sketch-design/ir_to_mermaid.py /tmp/head.json --base-ir /tmp/base.json \\
      --focus $(git diff --name-only origin/main)

For a code repository, replace the two scans with `python3 UV/scripts/uml.py REPO --ir head.json`.
"""

import argparse
import json
import os
import re
import sys

VIOLATION_COLOUR = "#d1242f"
OPS = {
    "plain": "-->",
    "new": "-->|new|",
    "violates": "-.->|violates|",
    "removed": "-.-x|removed|",
}


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def load_levels(path):
    data = load(path)
    if "levels" in data:
        return data["levels"] or []
    return (data.get("policy") or {}).get("levels") or []


def norm(path):
    path = path.replace("\\", "/").strip()
    while path.startswith("./"):
        path = path[2:]
    return path.strip("/")


def focus_suffixes(paths):
    """Every suffix of every focus path, so a repository-relative path matches a narrower scan root."""
    out = set()
    for raw in paths:
        parts = norm(raw).split("/")
        for k in range(len(parts)):
            out.add("/".join(parts[k:]))
    out.discard("")
    return out


def covered(suffix, file):
    """True when the focus names this module's file, a folder holding it, or (for a skill) its folder."""
    if file == suffix or file.startswith(suffix + "/"):
        return True
    if os.path.basename(file) == "SKILL.md":
        folder = os.path.dirname(file)
        return suffix == folder or suffix.startswith(folder + "/")
    return False


def focused(cls, suffixes):
    if suffixes is None:
        return True
    file = norm(cls.get("file") or "")
    return bool(file) and any(covered(s, file) for s in suffixes)


def component(mid):
    return mid.split(".", 1)[0]


def safe(text):
    return re.sub(r"[^A-Za-z0-9]", "_", text)


def label(text):
    return str(text).replace('"', "#quot;")


def edge_pairs(ir, classes):
    return {
        (e["from"], e["to"])
        for e in ir.get("edges", [])
        if not e.get("foreign")
        and e["from"] != e["to"]
        and e["from"] in classes
        and e["to"] in classes
    }


def violates(a, b, ranks):
    ra, rb = ranks.get(component(a)), ranks.get(component(b))
    return ra is not None and rb is not None and ra < rb


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Draw a uml-viewer IR as a Mermaid flowchart."
    )
    ap.add_argument("ir", help="IR JSON of the head revision")
    ap.add_argument(
        "--focus",
        nargs="+",
        action="extend",
        help="repository-relative paths the change touches",
    )
    ap.add_argument("--base-ir", help="IR JSON of the base revision")
    ap.add_argument("--policy", help="policy JSON whose levels override the IR's")
    ap.add_argument(
        "--max-nodes", type=int, default=25, help="drawn-node budget (default 25)"
    )
    a = ap.parse_args(argv)

    head = load(a.ir)
    base = load(a.base_ir) if a.base_ir else None
    levels = (
        load_levels(a.policy) if a.policy else (head.get("policy") or {}).get("levels")
    )
    ranks = {name: i for i, group in enumerate(levels or []) for name in group}
    suffixes = None if a.focus is None else focus_suffixes(a.focus)

    head_cls = {c["id"]: c for c in head["classes"]}
    head_edges = edge_pairs(head, head_cls)
    base_cls = {c["id"]: c for c in base["classes"]} if base else {}
    base_edges = edge_pairs(base, base_cls) if base else set()

    focus_head = {m for m, c in head_cls.items() if focused(c, suffixes)}
    focus_gone = {
        m for m, c in base_cls.items() if m not in head_cls and focused(c, suffixes)
    }

    neighbours = set()
    for x, y in head_edges:
        if x in focus_head and y not in focus_head:
            neighbours.add(y)
        if y in focus_head and x not in focus_head:
            neighbours.add(x)

    drawn = focus_head | neighbours | focus_gone
    omitted = 0
    if len(drawn) > a.max_nodes:
        degree = dict.fromkeys(neighbours, 0)
        for x, y in head_edges:
            if x in degree and y in focus_head:
                degree[x] += 1
            if y in degree and x in focus_head:
                degree[y] += 1
        droppable = sorted(neighbours, key=lambda n: (degree[n], n))
        while len(drawn) > a.max_nodes and droppable:
            drawn.discard(droppable.pop(0))
            omitted += 1
        if len(drawn) > a.max_nodes:
            print(
                f"warning: {len(drawn)} focused modules exceed --max-nodes {a.max_nodes}",
                file=sys.stderr,
            )

    def edges_among(nodes):
        out = []
        for x, y in sorted(head_edges):
            if x in nodes and y in nodes:
                if violates(x, y, ranks):
                    kind = "violates"
                elif base is not None and (x, y) not in base_edges:
                    kind = "new"
                else:
                    kind = "plain"
                out.append((x, y, kind))
        if base is not None:
            for x, y in sorted(base_edges):
                if x in nodes and y in nodes and (x, y) not in head_edges:
                    out.append((x, y, "removed"))
        return out

    all_nodes = sorted(drawn)
    names = {
        m: (head_cls.get(m) or base_cls.get(m) or {}).get("name") or m.split(".")[-1]
        for m in all_nodes
    }
    comps = {}
    for m in all_nodes:
        comps.setdefault(component(m), []).append(m)

    used = set()
    sg_ids = {}
    for comp in sorted(comps):
        sg_ids[comp] = f"cmp_{safe(comp)}"
        used.add(sg_ids[comp])
    node_ids = {}
    for m in all_nodes:
        nid, k = safe(m), 2
        while nid in used:
            nid = f"{safe(m)}_{k}"
            k += 1
        used.add(nid)
        node_ids[m] = nid

    lines = ["```mermaid", "graph LR"]
    if omitted:
        lines.append(f"    %% {omitted} neighbours omitted")
    if not all_nodes:
        lines.append("    %% no module matches --focus")
    for comp in sorted(comps):
        lines.append(f'    subgraph {sg_ids[comp]}["{label(comp)}"]')
        for m in comps[comp]:
            lines.append(f'        {node_ids[m]}["{label(names[m])}"]')
        lines.append("    end")

    violation_links = []
    for index, (x, y, kind) in enumerate(edges_among(drawn)):
        lines.append(f"    {node_ids[x]} {OPS[kind]} {node_ids[y]}")
        if kind == "violates":
            violation_links.append(index)
    for index in violation_links:
        lines.append(
            f"    linkStyle {index} stroke:{VIOLATION_COLOUR},color:{VIOLATION_COLOUR}"
        )

    changed = [node_ids[m] for m in all_nodes if m in focus_head]
    gone = [node_ids[m] for m in all_nodes if m in focus_gone]
    if changed or gone:
        lines.append("    classDef changed stroke-width:3px,stroke:#0969da")
        lines.append(
            "    classDef removed stroke:#8c959f,stroke-dasharray:5 5,color:#57606a"
        )
    if changed:
        lines.append("    class " + ",".join(changed) + " changed")
    if gone:
        lines.append("    class " + ",".join(gone) + " removed")
    lines.append("```")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
