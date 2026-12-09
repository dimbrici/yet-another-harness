#!/bin/sh
# Measure a tree with crapper (CRAP per function, with coverage from the node suites)
# and dryer (structural duplication), the two fast tools. mutator is slow and runs in
# CI only, through mutate.sh.
#
#   tools/metrics/measure.sh [--required] [--root DIR] [--out DIR]
#
# --root DIR  the tree to measure, default the current directory. CI passes a worktree
#             of the pull request's base here, so both sides are measured the same way.
# --out DIR   copy crap.edn and dry.edn to DIR and print nothing else. Without it, print
#             a one-line summary and write the full report to .metrics/report.md.
# --required  a missing tool is an error. Without it (make checks-full, the pre-push
#             hook) a missing tool prints a notice and the script exits 0.
#
# The tools come from the virtual environment install.sh makes, else from PATH.
# Report only: the exit status is non-zero only when a tool cannot run.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
venv=${METRICS_VENV:-${XDG_CACHE_HOME:-$HOME/.cache}/yet-another-harness/metrics-venv}
crap_threshold=10
dry_threshold=0.8

usage() {
    echo "usage: $0 [--required] [--root DIR] [--out DIR]" >&2
    exit 2
}

required=0
root=.
out=
while [ $# -gt 0 ]; do
    case "$1" in
        --required) required=1; shift ;;
        --root) [ $# -ge 2 ] || usage; root=$2; shift 2 ;;
        --out) [ $# -ge 2 ] || usage; out=$2; shift 2 ;;
        *) usage ;;
    esac
done

if [ -x "$venv/bin/crapper" ]; then
    PATH="$venv/bin:$PATH"
fi
for tool in crapper dryer; do
    if ! command -v "$tool" > /dev/null 2>&1; then
        if [ "$required" = 1 ]; then
            echo "measure.sh: $tool is not installed; run tools/metrics/install.sh" >&2
            exit 1
        fi
        echo "metrics: skipped, $tool is not installed (tools/metrics/install.sh installs the pinned tools)"
        exit 0
    fi
done

case "$out" in
    "" | /*) ;;
    *) out="$(pwd)/$out" ;;
esac
cd "$root"
mkdir -p .metrics

# Run a tool with its long table in a log, shown only when the tool fails.
run_logged() {
    log=$1
    shift
    if ! "$@" > "$log" 2>&1; then
        cat "$log" >&2
        echo "measure.sh: $1 failed in $(pwd)" >&2
        exit 1
    fi
}

# The suites' LCOV goes where crapper looks for TypeScript coverage. A failing suite
# leaves crapper scoring that run at 0% coverage, and the tests job reports the failure.
lcov=target/coverage/typescript/lcov.info
rm -f "$lcov"
run_logged .metrics/crapper.log crapper --coverage-command "'$here/suite.sh' all --coverage $lcov"
run_logged .metrics/dryer.log dryer --threshold "$dry_threshold"
# dryer writes nothing when the tree has no file it reads.
[ -f .metrics/dry.edn ] || echo '{:candidates []}' > .metrics/dry.edn

if [ -n "$out" ]; then
    mkdir -p "$out"
    cp .metrics/crap.edn .metrics/dry.edn "$out/"
    exit 0
fi

set -- --crap-head .metrics/crap.edn --dry-head .metrics/dry.edn \
    --crap-threshold "$crap_threshold" --dry-threshold "$dry_threshold"
node "$here/report.ts" "$@" > .metrics/report.md
node "$here/report.ts" "$@" --summary
echo "metrics: full report in $(pwd)/.metrics/report.md"
