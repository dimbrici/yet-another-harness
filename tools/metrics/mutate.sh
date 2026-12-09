#!/bin/sh
# Run mutator on the source files a branch changed, each against the test suite that
# owns it. Slow, so CI runs it on pull requests only, after measure.sh has written the
# coverage report it reuses.
#
#   tools/metrics/mutate.sh --base REV --out DIR
#
# Writes DIR/mutate/*.edn (mutator's snapshots) and DIR/notes.txt (one line per thing
# the report should say: files no suite covers, a suite whose baseline failed).
# Report only: survivors are not an error. The exit status is non-zero only when
# mutator cannot run.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
venv=${METRICS_VENV:-${XDG_CACHE_HOME:-$HOME/.cache}/yet-another-harness/metrics-venv}

usage() {
    echo "usage: $0 --base REV --out DIR" >&2
    exit 2
}

[ $# -eq 4 ] && [ "$1" = --base ] && [ "$3" = --out ] || usage
base=$2
out=$4
if [ -x "$venv/bin/mutator" ]; then
    PATH="$venv/bin:$PATH"
fi
command -v mutator > /dev/null 2>&1 || {
    echo "mutate.sh: mutator is not installed; run tools/metrics/install.sh" >&2
    exit 1
}

mkdir -p "$out/mutate"
notes="$out/notes.txt"
: > "$notes"

# The suite whose tests exercise a file, or nothing when no suite does.
suite_of() {
    case "$1" in
        */test/* | *.test.*) ;;
        pi-extensions/*.mjs | pi-extensions/*.ts) echo pi ;;
        tools/yeah/*.ts) echo yeah ;;
        tools/metrics/*.ts) echo metrics ;;
    esac
}

pi='' yeah='' metrics='' unowned=''
for file in $(git diff --name-only --diff-filter=AMR "$base"...HEAD); do
    case "$file" in
        *.ts | *.mjs | *.js | *.py) ;;
        *) continue ;;
    esac
    case "$(suite_of "$file")" in
        pi) pi="$pi $file" ;;
        yeah) yeah="$yeah $file" ;;
        metrics) metrics="$metrics $file" ;;
        *) case "$file" in */test/* | *.test.*) ;; *) unowned="$unowned $file" ;; esac ;;
    esac
done

if [ -n "$unowned" ]; then
    echo "Not mutated, no test suite covers them:$unowned" >> "$notes"
fi
if [ -z "$pi$yeah$metrics" ]; then
    echo "No changed source file has a test suite to mutate against." >> "$notes"
fi

mutate() {
    suite=$1
    shift
    [ $# -gt 0 ] || return 0
    status=0
    mutator --use-existing-coverage --test-command "'$here/suite.sh' $suite" "$@" \
        > ".metrics/mutator-$suite.log" 2>&1 || status=$?
    case "$status" in
        0 | 3) ;;
        2) echo "Mutation of the $suite files did not run: the $suite suite fails on the unmutated code." >> "$notes" ;;
        *)
            cat ".metrics/mutator-$suite.log" >&2
            echo "mutate.sh: mutator exited $status for the $suite suite" >&2
            exit 1
            ;;
    esac
}

mkdir -p .metrics
# The lists are space-separated repository paths, which have no spaces.
# shellcheck disable=SC2086
{
    mutate pi $pi
    mutate yeah $yeah
    mutate metrics $metrics
}
if [ -d .metrics/mutate ]; then
    cp .metrics/mutate/*.edn "$out/mutate/" 2> /dev/null || true
fi
