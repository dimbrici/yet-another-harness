// Tests for the metrics shell scripts: measure.sh's skip-or-fail on a missing tool,
// mutate.sh's choice of files and suites, and how both treat a tool's exit status.
// The tools themselves are faked on PATH; the real ones run in the metrics workflow.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const script = (name) => join(here, "..", name);
const scratch = mkdtempSync(join(tmpdir(), "metrics-scripts-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
function freshDir(name) {
  counter += 1;
  const dir = join(scratch, `${name}-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// A directory of fake tools: each logs its arguments and exits with $FAKE_EXIT.
function fakeTools(names) {
  const bin = freshDir("bin");
  for (const name of names) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\nexit "\${FAKE_EXIT:-0}"\n`);
    chmodSync(path, 0o755);
  }
  return bin;
}

function run(name, args, { cwd, bin, env = {} }) {
  const path = [bin, "/usr/bin", "/bin"].filter(Boolean).join(":");
  return spawnSync(script(name), args, {
    cwd,
    encoding: "utf8",
    env: { PATH: path, HOME: scratch, METRICS_VENV: join(scratch, "no-venv"), ...env },
  });
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function write(root, file, text = "x\n") {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

// A repository whose branch adds one file of each kind on top of a base commit.
function branchRepo() {
  const root = freshDir("repo");
  git(root, "init", "-q");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "commit.gpgsign", "false");
  write(root, "README.md");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  const base = git(root, "rev-parse", "HEAD");
  for (const file of [
    "pi-extensions/lib/a.mjs",
    "pi-extensions/tool.ts",
    "tools/yeah/b.ts",
    "tools/metrics/c.ts",
    "tools/other/d.py",
    "tools/yeah/test/e.test.ts",
    "docs/f.md",
  ]) {
    write(root, file);
  }
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "branch");
  return { root, base };
}

describe("measure.sh", () => {
  test("a missing tool is a notice and exit 0 by default", () => {
    const result = run("measure.sh", [], { cwd: freshDir("tree") });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /metrics: skipped, crapper is not installed/);
  });

  test("a missing tool is an error with --required", () => {
    const result = run("measure.sh", ["--required"], { cwd: freshDir("tree") });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /crapper is not installed/);
  });

  test("a failing tool fails the run and shows its log", () => {
    const bin = fakeTools(["crapper", "dryer"]);
    const log = join(freshDir("log"), "log");
    const result = run("measure.sh", ["--required", "--out", "out"], {
      cwd: freshDir("tree"),
      bin,
      env: { FAKE_LOG: log, FAKE_EXIT: "1" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /crapper failed/);
  });

  test("an unknown argument is a usage error", () => {
    assert.equal(run("measure.sh", ["--bogus"], { cwd: freshDir("tree") }).status, 2);
  });
});

describe("mutate.sh", () => {
  test("mutates each changed source file against the suite that owns it", () => {
    const { root, base } = branchRepo();
    const log = join(root, "fake.log");
    const result = run("mutate.sh", ["--base", base, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: log },
    });
    assert.equal(result.status, 0, result.stderr);
    const calls = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(calls.length, 3);
    assert.match(calls[0], /suite\.sh' pi pi-extensions\/lib\/a\.mjs pi-extensions\/tool\.ts$/);
    assert.match(calls[1], /suite\.sh' yeah tools\/yeah\/b\.ts$/);
    assert.match(calls[2], /suite\.sh' metrics tools\/metrics\/c\.ts$/);
    assert.ok(calls.every((call) => call.includes("--use-existing-coverage")));
  });

  test("notes the changed files no suite covers, and leaves out tests and docs", () => {
    const { root, base } = branchRepo();
    run("mutate.sh", ["--base", base, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: join(root, "fake.log") },
    });
    const notes = readFileSync(join(root, "out", "notes.txt"), "utf8");
    assert.equal(notes, "Not mutated, no test suite covers them: tools/other/d.py\n");
  });

  test("survivors (exit 3) are not an error", () => {
    const { root, base } = branchRepo();
    const result = run("mutate.sh", ["--base", base, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: join(root, "fake.log"), FAKE_EXIT: "3" },
    });
    assert.equal(result.status, 0, result.stderr);
  });

  test("a failing baseline (exit 2) becomes a note, not an error", () => {
    const { root, base } = branchRepo();
    const result = run("mutate.sh", ["--base", base, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: join(root, "fake.log"), FAKE_EXIT: "2" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(root, "out", "notes.txt"), "utf8"), /the pi suite fails on the unmutated code/);
  });

  test("any other exit fails the run", () => {
    const { root, base } = branchRepo();
    const result = run("mutate.sh", ["--base", base, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: join(root, "fake.log"), FAKE_EXIT: "1" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /mutator exited 1 for the pi suite/);
  });

  test("a branch with no covered source changes says so and runs nothing", () => {
    const { root } = branchRepo();
    const head = git(root, "rev-parse", "HEAD");
    const log = join(root, "fake.log");
    const result = run("mutate.sh", ["--base", head, "--out", "out"], {
      cwd: root,
      bin: fakeTools(["mutator"]),
      env: { FAKE_LOG: log },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(root, "out", "notes.txt"), "utf8"), /No changed source file/);
    assert.throws(() => readFileSync(log));
  });

  test("a missing mutator is an error, and bad arguments a usage error", () => {
    const { root, base } = branchRepo();
    assert.equal(run("mutate.sh", ["--base", base, "--out", "out"], { cwd: root }).status, 1);
    assert.equal(run("mutate.sh", ["--base", base], { cwd: root }).status, 2);
  });
});

describe("suite.sh", () => {
  test("an unknown suite is a usage error", () => {
    assert.equal(run("suite.sh", ["nope"], { cwd: freshDir("tree") }).status, 2);
    assert.equal(run("suite.sh", ["pi", "--cover", "x"], { cwd: freshDir("tree") }).status, 2);
  });

  test("a tree without the suite's tests is skipped with exit 0", () => {
    const result = run("suite.sh", ["pi"], { cwd: freshDir("tree") });
    assert.equal(result.status, 0);
    assert.match(result.stderr, /no test files/);
  });
});
