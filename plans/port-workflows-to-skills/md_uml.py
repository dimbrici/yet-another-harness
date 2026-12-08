#!/usr/bin/env python3
"""Render a framework tree (Markdown skills, workflows, role docs, helpers) with uml-viewer.

uml-viewer scans code (TypeScript, Python, Rust, Zig). This framework is mostly prose, so this
adds one scanner, "framework", and hands the result to uml-viewer's own build():

  module  = one skill directory (SKILL.md plus references/templates), or one other file
  id      = <component>.<name>; component is the skill's `metadata.scope` (or `layer`) when declared,
            otherwise the file's directory under the root (skills, workflows, agents|roles, helpers)
  members = level-2 Markdown headings, YAML top-level keys, shell/Python functions,
            and the files folded into a skill directory
  edge    = a literal reference to another module: its file name, `skills/<name>`,
            a back-ticked skill name, or an entry of a role card's `skills:` list

Usage:
  python3 md_uml.py ROOT --uml-viewer DIR --policy P.json --out O.html [--ir IR.json] [--title T]
"""

import argparse
import os
import re
import sys

EXTS = (".md", ".yaml", ".yml", ".sh", ".py")
SKIP_FILES = {"LICENSE", "README.md", "PROVENANCE.md"}


def front_matter(text):
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    return m.group(1) if m else ""


def fm_value(fm, key):
    m = re.search(r"^\s*%s:\s*(\S.*)$" % re.escape(key), fm, re.M)
    return m.group(1).strip().strip("'\"") if m else None


def fm_list(fm, key):
    m = re.search(r"^%s:\s*\n((?:\s+-\s+.*\n?)+)" % re.escape(key), fm + "\n", re.M)
    if not m:
        return []
    return [re.sub(r"\s+#.*$", "", ln.split("-", 1)[1]).strip().split("#")[0].strip()
            for ln in m.group(1).splitlines() if ln.strip()]


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def members(rel, text):
    ops = []
    for i, ln in enumerate(text.splitlines(), 1):
        if rel.endswith(".md"):
            m = re.match(r"^##\s+(.+?)\s*$", ln)
            kind = "function"
        elif rel.endswith((".yaml", ".yml")):
            m = re.match(r"^([A-Za-z_][\w-]*):", ln)
            kind = "const"
        elif rel.endswith(".sh"):
            m = re.match(r"^([A-Za-z_][\w-]*)\s*\(\)\s*\{", ln)
            kind = "function"
        else:
            m = re.match(r"^def\s+([A-Za-z_]\w*)", ln)
            kind = "function"
        if m:
            ops.append({"name": m.group(1), "line": i, "kind": kind})
    return ops


def scan(root, walker):
    sys.path.insert(0, SCANNERS_DIR)
    import scanners  # noqa: E402  (uml-viewer's own module)

    res = scanners.Result()
    modules = {}  # module id -> {file, texts:[(rel,text)], stereotype}
    tokens = {}   # reference token -> module id

    for absf, rel in walker.files(EXTS):
        rel = rel.replace(os.sep, "/")
        base = os.path.basename(rel)
        if base in SKIP_FILES or "/evals/" in rel:
            continue
        with open(absf, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        parts = rel.split("/")
        if "skills" in parts and parts.index("skills") + 1 < len(parts) - 1:
            k = parts.index("skills")
            skill = parts[k + 1]
            skill_md = os.path.join(root, *parts[:k + 2], "SKILL.md")
            fm = ""
            if os.path.exists(skill_md):
                with open(skill_md, encoding="utf-8") as fh:
                    fm = front_matter(fh.read())
            layer = fm_value(fm, "scope") or fm_value(fm, "layer") or "skills"
            mid = "%s.%s" % (layer, skill)
            mod = modules.setdefault(mid, {"file": "/".join(parts[:k + 2]) + "/SKILL.md",
                                           "texts": [], "stereotype": "skill", "name": skill})
            mod["texts"].append((rel, text))
            tokens["skills/" + skill] = mid
            tokens["`" + skill + "`"] = mid
            tokens["`" + skill + "/"] = mid
            tokens["\x00" + skill] = mid  # role-card list entry
            continue
        fm = front_matter(text)
        comp = fm_value(fm, "scope") or fm_value(fm, "layer") or (parts[-2] if len(parts) > 1 else "root")
        sub = parts[-3] if len(parts) > 2 and parts[-3] not in ("framework",) else None
        if sub and comp in ("templates", "legacy"):
            comp = sub + "." + comp
        name = slug(os.path.splitext(base)[0].replace("_AGENT", "").replace("_WORKFLOW", ""))
        mid = "%s.%s" % (comp, name)
        stereo = {"agents": "role", "roles": "role", "workflows": "workflow", "helpers": "runtime"}.get(comp.split(".")[0])
        if ".templates" in comp or ".legacy" in comp:
            stereo = "template"
        modules[mid] = {"file": rel, "texts": [(rel, text)], "stereotype": stereo, "name": name}
        tokens[base] = mid

    tok_re = {t: re.compile(r"(?<![\w-])" + re.escape(t) + r"(?![\w-])") for t in tokens if t[0] != "\x00"}
    for mid, mod in modules.items():
        ops, seen = [], set()
        for rel, text in mod["texts"]:
            if rel != mod["file"]:
                ops.append({"name": rel.split("/", 2)[-1].split("/", 1)[-1], "line": 1, "kind": "const"})
            ops += [o for o in members(rel, text) if rel == mod["file"]]
            res.sources[rel] = text
            for t, rx in tok_re.items():
                tgt = tokens[t]
                if tgt != mid and tgt not in seen and rx.search(text):
                    seen.add(tgt)
                    res.edge(mid, tgt)
            for entry in fm_list(front_matter(text), "skills"):
                tgt = tokens.get("\x00" + entry.split("#")[0].strip())
                if tgt and tgt != mid and tgt not in seen:
                    seen.add(tgt)
                    res.edge(mid, tgt)
        lines = sum(t.count("\n") + 1 for _, t in mod["texts"])
        res.classes.append({"id": mid, "name": mod["name"], "ns": mid, "lang": "framework",
                            "file": mod["file"], "stereotype": mod["stereotype"],
                            "ops": ops, "lines": lines})
    return res


SCANNERS_DIR = None


def main():
    global SCANNERS_DIR
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--uml-viewer", required=True, help="uml-viewer skill dir (has scripts/uml.py)")
    ap.add_argument("--policy", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ir")
    ap.add_argument("--title")
    a = ap.parse_args()
    SCANNERS_DIR = os.path.join(os.path.abspath(a.uml_viewer), "scripts")
    sys.path.insert(0, SCANNERS_DIR)
    import scanners  # noqa: E402
    import uml  # noqa: E402
    scanners.SCANNERS["framework"] = scan
    uml.build(a.root, os.path.abspath(a.policy), a.out, a.ir, False, True, a.title, ["framework"])


if __name__ == "__main__":
    main()
