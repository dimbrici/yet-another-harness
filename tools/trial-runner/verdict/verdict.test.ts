// Behaviour tests for the trial verdict (spec Rule 3: pass | fail | not-run | not-graded).
// Fixtures are real Harbor trial records (result.json + agent/pi.txt) copied from real runs, with
// machine paths replaced and two fields the verdict never reads (task_checksum, config) removed.
// Cases with no real record yet are made by copying a real fixture and changing one fact.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeTrial } from "./verdict.ts";

const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

function variant(from: string, edit: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "verdict-"));
  cpSync(fixture(from), dir, { recursive: true });
  edit(dir);
  return dir;
}

function editResult(dir: string, change: (r: Record<string, unknown>) => void): void {
  const path = join(dir, "result.json");
  const result = JSON.parse(readFileSync(path, "utf8"));
  change(result);
  writeFileSync(path, JSON.stringify(result));
}

test("check passes and agent settled normally: pass", () => {
  const record = judgeTrial(fixture("pass-mock"));
  assert.equal(record.verdict, "pass");
});

test("check fails and agent settled normally: fail", () => {
  const record = judgeTrial(fixture("fail-wrong-output"));
  assert.equal(record.verdict, "fail");
});

test("A12: real model says it is done but the check fails: fail, stop reason recorded", () => {
  const record = judgeTrial(fixture("fail-real-model"));
  assert.equal(record.verdict, "fail");
  assert.equal(record.stopReason, "stop");
});

test("A10: agent killed by timeout: not-run, even though the verifier still scored it 0", () => {
  const record = judgeTrial(fixture("agent-timeout"));
  assert.equal(record.verdict, "not-run");
  assert.equal(record.reward, 0);
});

test("provider error that pi reports with exit 0 and Harbor records as reward 0: not-run", () => {
  const record = judgeTrial(fixture("provider-error-exit0"));
  assert.equal(record.verdict, "not-run");
  assert.equal(record.stopReason, "error");
  assert.match(record.reason, /ENOTFOUND llmproxy/);
});

test("last model turn was aborted even though the check passed: not-run", () => {
  const dir = variant("pass-mock", (d) => {
    const path = join(d, "agent", "pi.txt");
    const text = readFileSync(path, "utf8").replaceAll('"stopReason":"stop"', '"stopReason":"aborted"');
    writeFileSync(path, text);
  });
  try {
    assert.equal(judgeTrial(dir).verdict, "not-run");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("check scored a pass but Harbor also recorded an exception: not-graded, never pass", () => {
  const dir = variant("pass-mock", (d) =>
    editResult(d, (r) => (r.exception_info = { exception_type: "RuntimeError", exception_message: "teardown" })),
  );
  try {
    const record = judgeTrial(dir);
    assert.equal(record.verdict, "not-graded");
    assert.equal(record.exception, "RuntimeError");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("pi settled but aborted (e.g. a paused choose): not-run", () => {
  const dir = variant("pass-mock", (d) => {
    const path = join(d, "agent", "pi.txt");
    const text = readFileSync(path, "utf8").replace('"aborted":false', '"aborted":true');
    writeFileSync(path, text);
  });
  try {
    assert.equal(judgeTrial(dir).verdict, "not-run");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("killed run left a torn last line in pi output: the rest still counts", () => {
  const dir = variant("pass-mock", (d) => {
    const path = join(d, "agent", "pi.txt");
    writeFileSync(path, readFileSync(path, "utf8") + '{"type":"agent_');
  });
  try {
    assert.equal(judgeTrial(dir).verdict, "pass");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("agent settled without a single model turn: the check decides, stop reason empty", () => {
  const dir = variant("pass-mock", (d) =>
    writeFileSync(join(d, "agent", "pi.txt"), '{"type":"agent_settled","aborted":false}\n'),
  );
  try {
    const record = judgeTrial(dir);
    assert.equal(record.verdict, "pass");
    assert.equal(record.stopReason, null);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("agent never started (no pi output at all): not-run", () => {
  const dir = variant("pass-mock", (d) => rmSync(join(d, "agent"), { recursive: true }));
  try {
    assert.equal(judgeTrial(dir).verdict, "not-run");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("A11 (real record): verifier could not start after a normal agent stop: not-graded", () => {
  const record = judgeTrial(fixture("verifier-crashed"));
  assert.equal(record.verdict, "not-graded");
  assert.equal(record.exception, "ValueError");
});

test("A11 (real record): exit-early cheat left no report, so no reward file: not-graded", () => {
  const record = judgeTrial(fixture("no-reward-file"));
  assert.equal(record.verdict, "not-graded");
  assert.equal(record.exception, "RewardFileNotFoundError");
});

test("Harbor marks the reward invalid: not-graded, never pass", () => {
  const dir = variant("pass-mock", (d) => editResult(d, (r) => (r.reward_valid = false)));
  try {
    assert.equal(judgeTrial(dir).verdict, "not-graded");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("verifier result present but carrying no rewards: not-graded", () => {
  const dir = variant("pass-mock", (d) => editResult(d, (r) => (r.verifier_result = { rewards: null })));
  try {
    assert.equal(judgeTrial(dir).verdict, "not-graded");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("reward outside the 0/1 contract (partial credit): not-graded", () => {
  const dir = variant("pass-mock", (d) =>
    editResult(d, (r) => (r.verifier_result = { rewards: { reward: 0.5 } })),
  );
  try {
    assert.equal(judgeTrial(dir).verdict, "not-graded");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("missing result.json is a broken record, not a verdict", () => {
  const dir = variant("pass-mock", (d) => rmSync(join(d, "result.json")));
  try {
    assert.throws(() => judgeTrial(dir), /result\.json/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
