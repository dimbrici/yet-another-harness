// Tests for sticky-comment.sh: it keeps one code metrics comment per pull request,
// edited in place, and never touches a comment someone else wrote. gh is faked on
// PATH: it serves comment pages from files and logs every call.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "sticky-comment.sh");
const scratch = mkdtempSync(join(tmpdir(), "sticky-comment-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const MARKER = "<!-- code-metrics-report -->";
const bot = "github-actions[bot]";
let counter = 0;

// Fake gh: GET of a comments page prints pages/<page>.json (or []); any other call
// is logged with its arguments and prints {}.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/calls.log"
case "$*" in
  *"/comments?per_page=100&page="*)
    page=\${*##*page=}
    page=\${page%% *}
    cat "$FAKE_DIR/pages/$page.json" 2>/dev/null || echo '[]'
    ;;
  *) echo '{}' ;;
esac
`;

function setup(pages) {
  counter += 1;
  const dir = join(scratch, `case-${counter}`);
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "pages"));
  writeFileSync(join(dir, "bin", "gh"), FAKE_GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  pages.forEach((comments, index) => {
    writeFileSync(join(dir, "pages", `${index + 1}.json`), JSON.stringify(comments));
  });
  writeFileSync(join(dir, "report.md"), `${MARKER}\n## Code metrics\n`);
  return dir;
}

function run(dir, args = ["owner/repo", "7", join(dir, "report.md")]) {
  const result = spawnSync(script, args, {
    encoding: "utf8",
    env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, FAKE_DIR: dir },
  });
  let calls = [];
  try {
    calls = readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n");
  } catch {}
  return { ...result, writes: calls.filter((call) => !call.includes("per_page")) };
}

const comment = (id, login, body) => ({ id, user: { login }, body });

test("posts a new comment when the pull request has none of ours", () => {
  const dir = setup([[comment(1, "someone", "hello")]]);
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.writes, [`api -X POST repos/owner/repo/issues/7/comments -F body=@${join(dir, "report.md")}`]);
});

test("edits our earlier comment in place", () => {
  const dir = setup([[comment(1, "someone", "hello"), comment(42, bot, `${MARKER}\nold`)]]);
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.writes, [`api -X PATCH repos/owner/repo/issues/comments/42 -F body=@${join(dir, "report.md")}`]);
});

test("finds our comment on a later page", () => {
  const full = Array.from({ length: 100 }, (_, i) => comment(i + 1, "someone", "hi"));
  const dir = setup([full, [comment(500, bot, `${MARKER}\nold`)]]);
  const result = run(dir);
  assert.deepEqual(result.writes, [`api -X PATCH repos/owner/repo/issues/comments/500 -F body=@${join(dir, "report.md")}`]);
});

test("ignores a comment with the marker that someone else wrote", () => {
  const dir = setup([[comment(9, "someone", `${MARKER}\nquoted`)]]);
  const result = run(dir);
  assert.match(result.writes[0], /-X POST/);
});

test("ignores our own comments that are not the metrics report", () => {
  const dir = setup([[comment(9, bot, "another bot comment")]]);
  const result = run(dir);
  assert.match(result.writes[0], /-X POST/);
});

test("bad arguments are a usage error, and a missing body file an error", () => {
  const dir = setup([[]]);
  assert.equal(run(dir, ["owner/repo", "7"]).status, 2);
  assert.equal(run(dir, ["owner/repo", "7", join(dir, "missing.md")]).status, 1);
});
