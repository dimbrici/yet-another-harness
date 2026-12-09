// Tests for the code metrics report: it reads the snapshots crapper, dryer and
// mutator write under .metrics/, compares a head run against a base run, and
// renders the Markdown that CI puts in the job summary and the sticky PR comment.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import {
  MARKER,
  compareCrap,
  compareDry,
  hasRegressions,
  lineOf,
  parseEdn,
  renderReport,
  summarizeMutation,
} from "../report.ts";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const read = (name) => parseEdn(readFileSync(fixture(name), "utf8"));
const script = fileURLToPath(new URL("../report.ts", import.meta.url));
const guard = fileURLToPath(new URL("../../check-commit-message.sh", import.meta.url));

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

describe("parseEdn", () => {
  test("reads maps with keyword keys, vectors, strings, numbers, nil and booleans", () => {
    assert.deepEqual(parseEdn('{:a 1, :b [2.5 -3 "x y"] :c nil :d true :e false}'), {
      a: 1,
      b: [2.5, -3, "x y"],
      c: null,
      d: true,
      e: false,
    });
  });

  test("keeps string keys and reads keyword values as their names", () => {
    assert.deepEqual(parseEdn('{"[\\"f\\",1]" :survived}'), { '["f",1]': "survived" });
  });

  test("reads lists like vectors and keeps hyphens in keyword names", () => {
    assert.deepEqual(parseEdn("{:end-line (1 2)}"), { "end-line": [1, 2] });
  });

  test("reads string escapes", () => {
    assert.equal(parseEdn('"a\\"b\\\\c\\nd"'), 'a"b\\c\nd');
  });

  test("rejects input it cannot read", () => {
    assert.throws(() => parseEdn("{:a"), /EDN/);
    assert.throws(() => parseEdn("{:a 1} extra"), /EDN/);
  });

  test("reads every snapshot fixture", () => {
    assert.equal(read("crap-head.edn").entries.length, 6);
    assert.equal(read("dry-head.edn").candidates[1].left.file, "tools/demo/c.ts");
    assert.equal(read("mutate/pi-extensions.lib.provider-error.edn").forms.length, 8);
  });
});

describe("compareCrap", () => {
  const options = { threshold: 10 };

  test("a function above the threshold that got worse or is new is a regression", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-head.edn"), options);
    assert.deepEqual(
      result.regressions.map((r) => [r.namespace, r.name, r.before, r.after]),
      [
        ["tools.demo.c", "GET /users", null, 20],
        ["tools.demo.a", "worse", 6, 17.8],
      ],
    );
  });

  test("an unchanged score above the threshold is not a regression", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-head.edn"), options);
    assert.ok(!result.regressions.some((r) => r.name === "stillBad"));
  });

  test("a function that dropped to the threshold or below is fixed", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-head.edn"), options);
    assert.deepEqual(
      result.fixed.map((r) => [r.name, r.before, r.after]),
      [["fixed", 42, 3]],
    );
  });

  test("a function above the threshold that was deleted is fixed", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-empty.edn"), options);
    assert.deepEqual(
      result.fixed.map((r) => [r.name, r.after]),
      [
        ["fixed", null],
        ["stillBad", null],
      ],
    );
  });

  test("counts functions above the threshold before and after, ignoring unscored ones", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-head.edn"), options);
    assert.equal(result.aboveBefore, 2);
    assert.equal(result.aboveAfter, 3);
  });

  test("without a base every function above the threshold is listed, worst first", () => {
    const result = compareCrap(null, read("crap-head.edn"), options);
    assert.equal(result.aboveBefore, null);
    assert.deepEqual(
      result.regressions.map((r) => r.name),
      ["stillBad", "GET /users", "worse"],
    );
  });

  test("a score exactly at the threshold is not above it, and dropping to it is a fix", () => {
    const at = (crap) => ({ entries: [{ name: "f", namespace: "n", complexity: 1, coverage: 0, crap }] });
    const result = compareCrap(at(12), at(10), options);
    assert.deepEqual([result.regressions, result.aboveAfter], [[], 0]);
    assert.deepEqual(result.fixed.map((r) => r.after), [10]);
  });

  test("worst lists the highest head scores, at most the limit", () => {
    const result = compareCrap(read("crap-base.edn"), read("crap-head.edn"), { threshold: 10, worst: 2 });
    assert.deepEqual(
      result.worst.map((r) => r.name),
      ["stillBad", "GET /users"],
    );
  });
});

describe("compareDry", () => {
  const options = { threshold: 0.8 };

  test("a pair at or above the threshold that the base did not have is added", () => {
    const result = compareDry(read("dry-base.edn"), read("dry-head.edn"), options);
    assert.deepEqual(
      result.added.map((p) => [p.left.file, p.right.file, p.score]),
      [["tools/demo/c.ts", "tools/demo/d.ts", 0.9]],
    );
  });

  test("a pair whose lines moved but whose files and shape match is the same pair", () => {
    const result = compareDry(read("dry-base.edn"), read("dry-head.edn"), options);
    assert.ok(!result.added.some((p) => p.left.file === "tools/demo/a.ts"));
  });

  test("a pair the head no longer has is removed", () => {
    const result = compareDry(read("dry-base.edn"), read("dry-head.edn"), options);
    assert.deepEqual(
      result.removed.map((p) => p.left.file),
      ["tools/demo/x.py"],
    );
  });

  test("the same pair with its sides swapped is the same pair", () => {
    const base = read("dry-base.edn");
    const swapped = {
      candidates: base.candidates.map((p) => ({
        ...p,
        left: p.right,
        right: p.left,
        "left-nodes": p["right-nodes"],
        "right-nodes": p["left-nodes"],
      })),
    };
    const result = compareDry(base, swapped, options);
    assert.deepEqual([result.added, result.removed], [[], []]);
  });

  test("a pair exactly at the threshold counts", () => {
    const result = compareDry(null, read("dry-head.edn"), { threshold: 0.9 });
    assert.equal(result.countAfter, 2);
  });

  test("pairs below the threshold are ignored and counts are kept", () => {
    const result = compareDry(read("dry-base.edn"), read("dry-head.edn"), { threshold: 0.86 });
    assert.equal(result.countBefore, 1);
    assert.equal(result.countAfter, 2);
    assert.deepEqual(result.removed, []);
  });

  test("without a base every pair is added", () => {
    const result = compareDry(null, read("dry-head.edn"), options);
    assert.equal(result.added.length, 2);
    assert.equal(result.countBefore, null);
  });
});

describe("summarizeMutation", () => {
  const snapshot = read("mutate/pi-extensions.lib.provider-error.edn");

  test("totals killed, survived and uncovered across forms", () => {
    const result = summarizeMutation([snapshot]);
    assert.deepEqual([result.killed, result.survived, result.uncovered], [20, 3, 0]);
  });

  test("lists each survivor with its file, function and mutation", () => {
    const result = summarizeMutation([snapshot]);
    assert.deepEqual(
      result.survivors.map((s) => [s.file, s.form, s.original, s.mutant]),
      [
        ["pi-extensions/lib/provider-error.mjs", "lastAssistant", "-", "+"],
        ["pi-extensions/lib/provider-error.mjs", "lastAssistant", "1", "0"],
        ["pi-extensions/lib/provider-error.mjs", "lastAssistant", "?.", "."],
      ],
    );
  });

  test("gives a survivor its line when the source text is supplied", () => {
    const source = "a\nb\n" + "x".repeat(800);
    const result = summarizeMutation([snapshot], { readSource: () => source });
    assert.equal(result.survivors[0].line, 3);
  });

  test("leaves the line out when the source is unavailable", () => {
    const result = summarizeMutation([snapshot], { readSource: () => null });
    assert.equal(result.survivors[0].line, null);
  });

  test("lists forms with uncovered sites", () => {
    const edited = {
      ...snapshot,
      forms: snapshot.forms.map((f) => (f.id === "defn/createState" ? { ...f, uncovered: 1 } : f)),
    };
    const result = summarizeMutation([edited]);
    assert.equal(result.uncovered, 1);
    assert.deepEqual(result.uncoveredForms, [
      { file: "pi-extensions/lib/provider-error.mjs", form: "createState", uncovered: 1 },
    ]);
  });
});

describe("lineOf", () => {
  test("counts newlines before a byte offset", () => {
    assert.equal(lineOf("ab\ncd\nef", 0), 1);
    assert.equal(lineOf("ab\ncd\nef", 3), 2);
    assert.equal(lineOf("ab\ncd\nef", 7), 3);
  });

  test("counts a newline at the very start", () => {
    assert.equal(lineOf("\nx", 1), 2);
  });

  test("counts bytes, not characters", () => {
    assert.equal(lineOf("é\nx", 3), 2);
  });
});

describe("renderReport", () => {
  const crap = compareCrap(read("crap-base.edn"), read("crap-head.edn"), { threshold: 10 });
  const dry = compareDry(read("dry-base.edn"), read("dry-head.edn"), { threshold: 0.8 });
  const mutation = summarizeMutation([read("mutate/pi-extensions.lib.provider-error.edn")]);
  const report = renderReport({ crap, dry, mutation, thresholds: { crap: 10, dry: 0.8 }, notes: ["a note"] });

  test("starts with the marker the sticky comment is found by", () => {
    assert.ok(report.startsWith(`${MARKER}\n`));
  });

  test("says the check is report-only", () => {
    assert.match(report, /report only/i);
  });

  test("names each regression, fix, new pair and survivor", () => {
    for (const text of ["`GET /users`", "`worse`", "6 → 17.8", "`fixed`", "tools/demo/c.ts:5-12", "`lastAssistant`"]) {
      assert.ok(report.includes(text), `missing ${text}`);
    }
  });

  test("shows the threshold counts before and after", () => {
    assert.match(report, /2 → 3/);
  });

  test("rounds scores to one decimal", () => {
    const precise = { regressions: [{ namespace: "n", name: "f", before: 6.04, after: 257.0597 }], fixed: [], aboveBefore: 0, aboveAfter: 1 };
    const text = renderReport({ crap: precise, dry, mutation: null, thresholds: { crap: 10, dry: 0.8 }, notes: [] });
    assert.match(text, /6 → 257\.1/);
  });

  test("without a base lists functions above the threshold, not regressions", () => {
    const headOnly = compareCrap(null, read("crap-head.edn"), { threshold: 10 });
    const dryHeadOnly = compareDry(null, read("dry-head.edn"), { threshold: 0.8 });
    const text = renderReport({ crap: headOnly, dry: dryHeadOnly, mutation: null, thresholds: { crap: 10, dry: 0.8 }, notes: [] });
    assert.match(text, /\*\*Above the threshold\*\*/);
    assert.match(text, /\*\*At or above the threshold\*\*/);
    assert.doesNotMatch(text, /Regressions|new →|\*\*New\*\*|\*\*Gone\*\*/);
  });

  test("says None for an empty group and gives a survivor with no line its file alone", () => {
    const quiet = { regressions: [], fixed: [], aboveBefore: 0, aboveAfter: 0 };
    const survivor = { file: "a.ts", form: "f", original: ">", mutant: ">=", line: null };
    const lone = { killed: 0, survived: 1, uncovered: 0, survivors: [survivor], uncoveredForms: [] };
    const text = renderReport({ crap: quiet, dry, mutation: lone, thresholds: { crap: 10, dry: 0.8 }, notes: [] });
    assert.match(text, /\*\*Regressions\*\*\nNone\./);
    assert.match(text, /- `a\.ts` `f` `>` → `>=`/);
    assert.match(text, /Functions above 10: 0 → 0/);
  });

  test("carries the notes", () => {
    assert.match(report, /a note/);
  });

  test("says when mutation testing did not run", () => {
    const without = renderReport({ crap, dry, mutation: null, thresholds: { crap: 10, dry: 0.8 }, notes: [] });
    assert.match(without, /Mutation[\s\S]*not run/i);
  });

  test("passes the repository's AI-credit guard, so the attribution filter never edits it", () => {
    const result = spawnSync(guard, ["--stdin"], { input: report, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

describe("hasRegressions", () => {
  const thresholds = { threshold: 10 };

  test("is false when every list is empty and every mutant was killed", () => {
    const clean = { survived: 0, uncovered: 0 };
    assert.equal(hasRegressions({ crap: { regressions: [] }, dry: { added: [] }, mutation: clean }), false);
  });

  test("is true for a single CRAP regression", () => {
    const one = { regressions: [{}] };
    assert.equal(hasRegressions({ crap: one, dry: { added: [] }, mutation: null }), true);
  });

  test("is true for a CRAP regression, a new pair, a survivor or an uncovered site", () => {
    const crap = compareCrap(read("crap-base.edn"), read("crap-head.edn"), thresholds);
    const none = { regressions: [] };
    const noDry = { added: [] };
    const clean = { survived: 0, uncovered: 0 };
    assert.equal(hasRegressions({ crap, dry: noDry, mutation: clean }), true);
    assert.equal(hasRegressions({ crap: none, dry: { added: [{}] }, mutation: clean }), true);
    assert.equal(hasRegressions({ crap: none, dry: noDry, mutation: { survived: 1, uncovered: 0 } }), true);
    assert.equal(hasRegressions({ crap: none, dry: noDry, mutation: { survived: 0, uncovered: 1 } }), true);
    assert.equal(hasRegressions({ crap: none, dry: noDry, mutation: null }), false);
  });
});

describe("command line", () => {
  test("prints the report and exits 0 even with regressions", () => {
    const result = run([
      "--crap-base", fixture("crap-base.edn"),
      "--crap-head", fixture("crap-head.edn"),
      "--dry-base", fixture("dry-base.edn"),
      "--dry-head", fixture("dry-head.edn"),
      "--mutate-dir", fixture("mutate"),
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.startsWith(MARKER));
    assert.match(result.stdout, /`lastAssistant`/);
  });

  test("exits 1 with --fail-on-regression when there is a regression", () => {
    const result = run([
      "--crap-head", fixture("crap-head.edn"),
      "--dry-head", fixture("dry-head.edn"),
      "--fail-on-regression",
    ]);
    assert.equal(result.status, 1);
  });

  test("a missing base is fine, and --note lines are carried", () => {
    const result = run([
      "--crap-head", fixture("crap-head.edn"),
      "--dry-head", fixture("dry-head.edn"),
      "--note", "base not measured",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /base not measured/);
    assert.match(result.stdout, /^Functions above 10: 3$/m);
  });

  test("thresholds can be set", () => {
    const result = run([
      "--crap-head", fixture("crap-head.edn"),
      "--dry-head", fixture("dry-head.edn"),
      "--crap-threshold", "25",
      "--fail-on-regression",
      "--dry-threshold", "0.95",
    ]);
    // stillBad (30) is still above 25 with no base, so this fails on CRAP alone.
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout, /`worse`/);
  });

  test("--summary prints one line of counts instead of the report", () => {
    const result = run([
      "--crap-base", fixture("crap-base.edn"),
      "--crap-head", fixture("crap-head.edn"),
      "--dry-base", fixture("dry-base.edn"),
      "--dry-head", fixture("dry-head.edn"),
      "--summary",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout,
      "metrics (report only): 3 functions above CRAP 10, 2 new or worse; 2 duplicate pairs at or above 0.8, 1 new\n",
    );
  });

  test("--summary without a base gives the counts alone", () => {
    const result = run(["--crap-head", fixture("crap-head.edn"), "--dry-head", fixture("dry-head.edn"), "--summary"]);
    assert.equal(
      result.stdout,
      "metrics (report only): 3 functions above CRAP 10; 2 duplicate pairs at or above 0.8\n",
    );
  });

  test("--summary says one function, not one functions", () => {
    const result = run(["--crap-head", fixture("crap-head.edn"), "--dry-head", fixture("dry-head.edn"), "--crap-threshold", "25", "--summary"]);
    assert.match(result.stdout, /: 1 function above CRAP 25;/);
  });

  test("a flag given where a value belongs is a usage error", () => {
    const result = run(["--crap-head", fixture("crap-head.edn"), "--dry-head", fixture("dry-head.edn"), "--note", "--summary"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--note needs a value/);
  });

  test("a missing head snapshot or an unknown flag is a usage error", () => {
    const missing = run(["--dry-head", fixture("dry-head.edn")]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /--crap-head is required/);
    assert.equal(run(["--crap-head", fixture("crap-head.edn"), "--dry-head", fixture("dry-head.edn"), "--bogus"]).status, 2);
  });
});
