#!/usr/bin/env python3
"""Enforce the ring dependency rule and acyclicity across framework/ and pi-extensions/.

The rings, inner first: portable skills < harness skills < role cards < helpers <
pi extensions. An inner ring never names an outer one.

Reads the ring ranking from `.uml/policy.json` (shared with the visual diagram)
and runs the same `md_uml.scan()` scanner used by `sketch-design`, so the check
and the diagram can never disagree.

Exit codes:
  0  0 unassigned modules, 0 outward references, 0 cycles
  1  one or more policy violations, cycles, or unassigned modules found
  2  usage or configuration error (missing directory or unreadable policy)
"""

import argparse
import json
import os
import sys

HELPERS_DIR = os.path.dirname(os.path.abspath(__file__))
FRAMEWORK_DIR = os.path.dirname(HELPERS_DIR)
REPO_ROOT = os.path.dirname(FRAMEWORK_DIR)
SKETCH_DESIGN_DIR = os.path.join(FRAMEWORK_DIR, "skills", "sketch-design")


def load_scanner():
    if SKETCH_DESIGN_DIR not in sys.path:
        sys.path.insert(0, SKETCH_DESIGN_DIR)
    import md_uml

    return md_uml


def rank_of(module_id, levels):
    component = module_id.split(".", 1)[0]
    for rank, group in enumerate(levels):
        if component in group or module_id in group:
            return rank
    return None


def find_cycles(nodes, edges):
    """Return canonical simple cycles in the directed graph (sorted, deduplicated)."""
    adj = {node: [] for node in nodes}
    for src, dst in sorted(edges):
        adj.setdefault(src, []).append(dst)

    cycles = set()
    state = {}  # 0/absent=unvisited, 1=visiting, 2=done
    stack = []
    pos = {}

    def dfs(u):
        state[u] = 1
        pos[u] = len(stack)
        stack.append(u)
        for v in adj.get(u, ()):
            st = state.get(v, 0)
            if st == 1:
                cycle = stack[pos[v]:]
                min_i = min(range(len(cycle)), key=cycle.__getitem__)
                canonical = tuple(cycle[min_i:] + cycle[:min_i])
                cycles.add(canonical)
            elif st == 0:
                dfs(v)
        stack.pop()
        pos.pop(u, None)
        state[u] = 2

    for node in sorted(nodes):
        if state.get(node, 0) == 0:
            dfs(node)

    return sorted(cycles)


DEFAULT_INCLUDE = ("framework", "pi-extensions")


def check(root, policy_path, include=None):
    if not os.path.isdir(root):
        sys.stderr.write(f"check_scope: root directory not found: {root}\n")
        return 2
    try:
        with open(policy_path, encoding="utf-8") as fh:
            policy = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        sys.stderr.write(f"check_scope: cannot read policy {policy_path}: {exc}\n")
        return 2

    levels = policy.get("levels")
    if not isinstance(levels, list) or not levels:
        sys.stderr.write(f"check_scope: policy {policy_path} has no 'levels' list\n")
        return 2

    md_uml = load_scanner()
    md_uml.SCANNERS_DIR = None
    res = md_uml.scan(root, include=include)

    nodes = sorted(c["id"] for c in res.classes)
    edges = sorted(set(res.edges))

    unassigned = [m for m in nodes if rank_of(m, levels) is None]
    violations = []
    for src, dst in edges:
        r_src = rank_of(src, levels)
        r_dst = rank_of(dst, levels)
        if r_src is not None and r_dst is not None and r_dst > r_src:
            violations.append((src, dst))

    cycles = find_cycles(nodes, edges)

    if unassigned or violations or cycles:
        for mod in unassigned:
            sys.stderr.write(f"check_scope: unassigned module {mod} (not in policy levels)\n")
        for src, dst in violations:
            sys.stderr.write(f"check_scope: outward dependency violation: {src} -> {dst}\n")
        for cyc in cycles:
            chain = " -> ".join([*cyc, cyc[0]])
            sys.stderr.write(f"check_scope: dependency cycle: {chain}\n")
        sys.stderr.write(
            f"check_scope: FAILED ({len(nodes)} modules, {len(edges)} edges, "
            f"{len(unassigned)} unassigned, {len(violations)} violations, {len(cycles)} cycles)\n"
        )
        return 1

    print(
        f"check_scope: ok ({len(nodes)} modules, {len(edges)} edges, "
        f"0 violations, 0 cycles)"
    )
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check framework ring boundaries and acyclicity.")
    ap.add_argument("--root", help="folder to scan (default: the repository, limited to --include)")
    ap.add_argument("--include", action="append", help="scan only this folder under --root (repeatable)")
    ap.add_argument("--policy", default=os.path.join(REPO_ROOT, ".uml", "policy.json"))
    args = ap.parse_args(argv)
    if args.root is None:
        return check(REPO_ROOT, args.policy, args.include or list(DEFAULT_INCLUDE))
    return check(args.root, args.policy, args.include)


if __name__ == "__main__":
    raise SystemExit(main())
