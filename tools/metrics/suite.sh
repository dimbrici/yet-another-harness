#!/bin/sh
# Run one of the repository's node test suites from the current directory, which is the
# tree being measured: the checkout, a base worktree, or a mutator worker.
#
#   tools/metrics/suite.sh SUITE [--coverage LCOV]
#
# SUITE is pi (pi-extensions), yeah (tools/yeah), metrics (tools/metrics) or all.
# --coverage also writes node's built-in LCOV report to LCOV. A test file pattern that
# matches nothing in this tree is skipped, so the script runs on an older base too.
set -eu

usage() {
    echo "usage: $0 pi|yeah|metrics|all [--coverage LCOV]" >&2
    exit 2
}

[ $# -eq 1 ] || [ $# -eq 3 ] || usage
case "$1" in
    pi) patterns='pi-extensions/test/*.test.mjs' ;;
    yeah) patterns='tools/yeah/test/*.test.ts' ;;
    metrics) patterns='tools/metrics/test/*.test.ts' ;;
    all) patterns='pi-extensions/test/*.test.mjs tools/yeah/test/*.test.ts tools/metrics/test/*.test.ts' ;;
    *) usage ;;
esac
lcov=
if [ $# -eq 3 ]; then
    [ "$2" = --coverage ] || usage
    lcov=$3
fi

# Expand each pattern here; one that matched nothing stays literal and is dropped.
set --
for pattern in $patterns; do
    for file in $pattern; do
        [ -e "$file" ] && set -- "$@" "$file"
    done
done
if [ $# -eq 0 ]; then
    echo "suite.sh: no test files in $(pwd)" >&2
    exit 0
fi

# The pi suite needs a relay library; the tracked fixture keeps it self-contained.
export ORCH_RELAY_LIB="${ORCH_RELAY_LIB:-pi-extensions/test/fixtures/relay-lib.sh}"

if [ -z "$lcov" ]; then
    exec node --test --test-timeout=60000 "$@"
fi
# A failing test still leaves a usable report, so coverage mode exits 0 and says so:
# crapper discards every report when its coverage command fails, which would score the
# whole tree at 0% for one failing test. The tests job is where a failure counts.
mkdir -p "$(dirname "$lcov")"
status=0
node --test --test-timeout=60000 --experimental-test-coverage \
    --test-reporter=lcov --test-reporter-destination="$lcov" \
    --test-reporter=dot --test-reporter-destination=stdout "$@" || status=$?
if [ "$status" != 0 ]; then
    echo "suite.sh: tests failed (exit $status); coverage is from the run as it was" >&2
fi
