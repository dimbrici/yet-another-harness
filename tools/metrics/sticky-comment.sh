#!/bin/sh
# Keep one code metrics comment on a pull request: edit the earlier one in place, or
# post it the first time. Ours is the comment github-actions[bot] wrote whose body
# starts with the report's marker; nobody else's comment is ever edited.
#
#   tools/metrics/sticky-comment.sh OWNER/REPO PR BODY_FILE
#
# Needs gh and jq, and GH_TOKEN with pull-requests: write. A comment written with the
# workflow's GITHUB_TOKEN starts no other workflow run, so strip-ai-attribution never
# sees it; the report carries no attribution line for it to strip anyway.
set -eu

marker='<!-- code-metrics-report -->'
author='github-actions[bot]'

[ $# -eq 3 ] || {
    echo "usage: $0 OWNER/REPO PR BODY_FILE" >&2
    exit 2
}
repo=$1
pr=$2
body=$3
[ -f "$body" ] || {
    echo "sticky-comment.sh: no body file $body" >&2
    exit 1
}

# Page by hand: 100 comments a page, until a page comes back short.
id=
page=1
while [ -z "$id" ]; do
    comments=$(gh api "repos/$repo/issues/$pr/comments?per_page=100&page=$page")
    id=$(printf '%s' "$comments" | jq -r --arg author "$author" --arg marker "$marker" \
        '[.[] | select(.user.login == $author and (.body | startswith($marker)))][0].id // empty')
    [ "$(printf '%s' "$comments" | jq length)" -eq 100 ] || break
    page=$((page + 1))
done

if [ -n "$id" ]; then
    gh api -X PATCH "repos/$repo/issues/comments/$id" -F "body=@$body" > /dev/null
    echo "updated the code metrics comment ($id)"
else
    gh api -X POST "repos/$repo/issues/$pr/comments" -F "body=@$body" > /dev/null
    echo "posted the code metrics comment"
fi
