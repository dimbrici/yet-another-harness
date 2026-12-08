#!/bin/sh
# Reject commit messages that credit an AI tool or agent as an author.
#
# Authorship claims are the human's to make. A trailer naming a model, an emoji
# signature, or a "generated with" line turns a reviewable commit into marketing,
# and once it is on main only a history rewrite removes it.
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

# Print matching lines of one message; empty output means clean.
scan() {
    printf '%s\n' "$1" | grep -Ein \
        -e "co-authored-by:[^@]*((${tools}))" \
        -e "co-authored-by:.*(noreply@(anthropic|openai)\.com)" \
        -e "generated (with|by|using) (an? )?((${tools})|\[?(claude|chatgpt|copilot|gemini|cursor))" \
        -e "written (with|by) (an? )?(ai|llm|language model|((${tools})))" \
        -e "assisted by (an? )?(ai|llm|language model|((${tools})))" \
        -e "^((claude|codex|cursor)-session|(claude|codex)-sdk|aider):" \
        -e "🤖|${robot}" \
        || true
}

explain() {
    cat >&2 <<'EOF'

A commit message must not credit an AI tool or agent as an author. Authorship is
yours to claim, and a squash merge copies these lines onto main permanently.
Remove the line(s) above and try again.

If the message intentionally quotes such a line (a test fixture for this hook, for
example), override once with: git commit --no-verify
EOF
}

status=0
case "${1:-}" in
    --stdin)
        msg=$(cat)
        if found=$(scan "$msg") && [ -n "$found" ]; then
            echo "commit-msg: this message credits an AI tool as an author:" >&2
            printf '%s\n' "$found" | sed 's/^/  line /' >&2
            explain
            status=1
        fi
        ;;
    --range)
        range=${2:?usage: $0 --range <base>..<head>}
        for sha in $(git log --format=%H "$range"); do
            msg=$(git log -1 --format=%B "$sha")
            if found=$(scan "$msg") && [ -n "$found" ]; then
                subject=$(git log -1 --format=%s "$sha")
                echo "commit-msg: ${sha%????????????????????????????????} ${subject}" >&2
                printf '%s\n' "$found" | sed 's/^/  /' >&2
                status=1
            fi
        done
        [ "$status" -eq 0 ] || explain
        ;;
    --text)
        if found=$(scan "${2:?-usage: $0 --text <text>}") && [ -n "$found" ]; then
            echo "commit-msg: this text credits an AI tool as an author:" >&2
            printf '%s\n' "$found" | sed 's/^/  /' >&2
            explain
            status=1
        fi
        ;;
    "" | -h | --help)
        echo "usage: $0 <commit-msg-file> | --stdin | --range A..B | --text <text>" >&2
        exit 2
        ;;
    *)
        if found=$(scan "$(cat "$1")") && [ -n "$found" ]; then
            echo "commit-msg: this message credits an AI tool as an author:" >&2
            printf '%s\n' "$found" | sed 's/^/  line /' >&2
            explain
            status=1
        fi
        ;;
esac

exit "$status"
