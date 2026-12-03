#!/bin/sh
# Reject commit messages that credit an AI tool or agent, or that carry a co-author
# trailer. Authorship claims are the human's to make. A co-author trailer, a
# "generated with" line, or an emoji signature turns a reviewable commit into
# marketing, and once it is on main only a history rewrite removes it.
#
# Every co-author trailer is rejected, whatever name it carries and in any
# capitalization. The other rules catch vendor credit lines that are not written as
# a co-author trailer.
#
# Modes:
#   check-commit-message.sh <file>        commit-msg hook (pre-commit passes it)
#   check-commit-message.sh --stdin       check text on standard input
#   check-commit-message.sh --range A..B  check every commit message in a range
#   check-commit-message.sh --text "..."  check an arbitrary title or paragraph
#
# Exit 0 when clean, 1 when something was flagged, 2 on usage error.
set -eu

tools='claude|anthropic|openai|chatgpt|gpt-?[0-9]|copilot|gemini|cursor|codex|devin|windsurf|aider|ollama|mistral|llama'
# U+1F916 robot, built from bytes so this script stays ASCII.
robot=$(printf '\360\237\244\226')

usage() {
    echo "usage: $0 <commit-msg-file> | --stdin | --range A..B | --text <text>" >&2
    exit 2
}

# Print matching lines of one message; empty output means clean.
scan() {
    printf '%s\n' "$1" | grep -Ein \
        -e 'co-authored-by[[:space:]]*:' \
        -e "generated (with|by|using) (an? )?(ai|llm|language model|(${tools}))" \
        -e "written (with|by) (an? )?(ai|llm|language model|(${tools}))" \
        -e "assisted by (an? )?(ai|llm|language model|(${tools}))" \
        -e 'noreply@(anthropic|openai)\.com' \
        -e "^((claude|codex|cursor)-session|(claude|codex)-sdk|aider):" \
        -e "🤖|${robot}" \
        || true
}

explain() {
    cat >&2 <<'EOF'

A commit message must not credit an AI tool or agent as an author, and must not
carry a co-author trailer. Authorship is yours to claim, and a squash merge copies
these lines onto main permanently. Remove the line(s) above and try again.

If the message intentionally quotes such a line (a test fixture for this hook, for
example), override once with: git commit --no-verify
EOF
}

# Refuse a message and print the offending lines. $1 is the heading, $2 the matches.
reject() {
    echo "commit-msg: $1" >&2
    printf '%s\n' "$2" | sed 's/^/  /' >&2
    explain
}

status=0
case "${1:-}" in
    --stdin)
        msg=$(cat)
        if found=$(scan "$msg") && [ -n "$found" ]; then
            reject "this message credits an AI tool or carries a co-author trailer:" "$found"
            status=1
        fi
        ;;
    --range)
        [ $# -eq 2 ] || usage
        range=$2
        commits=$(git log --format=%H "$range") || {
            echo "commit-msg: cannot read commit range: $range" >&2
            exit 2
        }
        total=0
        flagged=0
        for sha in $commits; do
            total=$((total + 1))
            msg=$(git log -1 --format=%B "$sha")
            if found=$(scan "$msg") && [ -n "$found" ]; then
                flagged=$((flagged + 1))
                subject=$(git log -1 --format=%s "$sha")
                short=$(printf '%s' "$sha" | cut -c1-7)
                echo "commit-msg: $short $subject" >&2
                printf '%s\n' "$found" | sed 's/^/  /' >&2
            fi
        done
        echo "examined $total commit messages, flagged $flagged" >&2
        if [ "$flagged" -ne 0 ]; then
            explain
            status=1
        fi
        ;;
    --text)
        [ $# -eq 2 ] || usage
        if found=$(scan "$2") && [ -n "$found" ]; then
            reject "this text credits an AI tool or carries a co-author trailer:" "$found"
            status=1
        fi
        ;;
    "" | -h | --help)
        usage
        ;;
    -*)
        usage
        ;;
    *)
        [ -f "$1" ] || {
            echo "commit-msg: no such message file: $1" >&2
            exit 2
        }
        if found=$(scan "$(cat "$1")") && [ -n "$found" ]; then
            reject "this message credits an AI tool or carries a co-author trailer:" "$found"
            status=1
        fi
        ;;
esac

exit "$status"
