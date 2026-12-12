// Tests for the generated dispatch relay script.
//
// The script is rendered, written to a temp dir, and run under real `bash` with a
// stub `herdr` first on PATH. The stub answers `agent get` from a file the test
// rewrites between polls, and records every `agent prompt` call, so the test counts
// events instead of trusting the log.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { relayScript, shellQuote, briefMismatch } from "../lib/relay-script.mjs";
import { findRelayLib as relayLib, RELAY_LIB_HINT } from "./orch-test-home.mjs";
import { forAllAsync, gen } from "./property.mjs";

const SESSION_TURN = join(import.meta.dirname, "..", "lib", "session-turn.mjs");

const RELAY_LIB_SOURCE = relayLib();

let box;

beforeEach(() => {
  box = makeBox();
});

// The relay runs in its own process group, so killing the group also takes the
// children it may be waiting on (a herdr wait, the guard's sleep). Killing the bash
// process alone left those writing into the box while teardown removed it.
function killRelay(relay) {
  if (!relay || relay.exitCode !== null) return;
  try {
    process.kill(-relay.pid, "SIGKILL");
  } catch {
    relay.kill("SIGKILL");
  }
}

afterEach(() => {
  killRelay(box.relay);
  // The inbox starts unwritable on purpose: make it removable again before teardown.
  for (const sub of ["pending", "processed"]) {
    try {
      chmodSync(join(box.inbox, sub), 0o755);
    } catch {}
  }
  rmSync(box.root, { recursive: true, force: true });
});

function makeBox() {
  const root = mkdtempSync(join(tmpdir(), "relay-script-test-"));
  const box = {
    root,
    binDir: join(root, "bin"),
    stateFile: join(root, "state.json"),
    promptsFile: join(root, "prompts.log"),
    report: join(root, "report.md"),
    stamp: join(root, "armed.stamp"),
    log: join(root, "relay.log"),
    lib: join(root, "relay-lib.sh"),
    inbox: join(root, "inbox"),
    session: join(root, "session.jsonl"),
    waitsFile: join(root, "waits.log"),
    finalDir: join(root, "final"),
    armedAt: Date.now() - 1000,
  };
  mkdirSync(box.finalDir);
  mkdirSync(box.binDir);
  // Every test owns its inbox: without this a relay would write into the production
  // directory. It starts unwritable, so the generated relay falls back to the text
  // prompt and the assertions below keep proving that transport. box.openInbox()
  // switches the same relay onto the inbox path.
  mkdirSync(join(box.inbox, "pending"), { recursive: true });
  mkdirSync(join(box.inbox, "processed"), { recursive: true });
  chmodSync(join(box.inbox, "pending"), 0o500);
  chmodSync(join(box.inbox, "processed"), 0o500);
  box.openInbox = () => {
    chmodSync(join(box.inbox, "pending"), 0o755);
    chmodSync(join(box.inbox, "processed"), 0o755);
  };
  box.inboxEvents = () => {
    const directory = join(box.inbox, "pending");
    if (!existsSync(directory)) return [];
    return readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")));
  };
  // The library under test is copied unchanged, so the test proves the real helpers.
  assert.ok(RELAY_LIB_SOURCE, `no relay-lib.sh found: ${RELAY_LIB_HINT}`);
  copyFileSync(RELAY_LIB_SOURCE, box.lib);
  // `herdr` must answer `agent get` with the file the test rewrites, and `agent list`
  // with a registry. Prompts are recorded, never delivered.
  writeFileSync(
    join(box.binDir, "herdr"),
    `#!/usr/bin/env bash
if [ "$1$2" = "agentget" ] || [ "$2" = "get" ]; then
  if [ -f "${box.root}/get-hangs" ]; then exec sleep 1000; fi
  cat "${box.stateFile}"
  exit 0
fi
if [ "$2" = "list" ]; then
  printf '{"result":{"agents":[]}}\\n'
  exit 0
fi
if [ "$2" = "prompt" ]; then
  printf '%s\\t%s\\n' "$3" "$4" >> "${box.promptsFile}"
  exit 0
fi
if [ "$2" = "wait" ]; then
  # Real herdr blocks until the state matches; the stub times out at once, as herdr
  # does on --timeout: exit 1 with a timeout error. Two failure modes on demand:
  # a wait that never returns, and one that fails instantly with a non-timeout error.
  shift 2
  printf '%s\\n' "$*" >> "${box.waitsFile}"
  if [ -f "${box.root}/wait-hangs" ]; then exec sleep 1000; fi
  if [ -f "${box.root}/wait-fails" ]; then
    printf '{"error":{"code":"agent_not_found","message":"agent target not found"}}\\n'
    exit 1
  fi
  sleep 0.05
  printf '{"error":{"code":"timeout","message":"timed out waiting for agent status"}}\\n'
  exit 1
fi
exit 0
`,
    "utf8",
  );
  chmodSync(join(box.binDir, "herdr"), 0o755);
  const withSession = (agent) => ({ ...agent, agent_session: { agent: "pi", kind: "path", value: box.session } });
  writeFileSync(box.stateFile, JSON.stringify({ result: { agent: withSession({ agent_status: "working" }) } }), "utf8");
  writeFileSync(box.stamp, "", "utf8");
  box.prompts = () =>
    existsPrompts(box) ? readFileSync(box.promptsFile, "utf8").trim().split("\n").filter(Boolean) : [];
  box.state = (agent) => {
    writeFileSync(box.stateFile, JSON.stringify({ result: { agent: withSession(agent) } }), "utf8");
  };
  box.gone = () =>
    writeFileSync(box.stateFile, JSON.stringify({ error: { code: "agent_not_found", message: "no such agent" } }), "utf8");
  box.unparseable = () => writeFileSync(box.stateFile, "this is not json at all", "utf8");
  box.withReport = (marker) => {
    writeFileSync(box.report, `body\n${marker}\n`, "utf8");
    spawnSync("touch", ["-t", "203001010000.00", box.report]);
  };
  // Session entries in the shape pi writes; each call appends one.
  let entryCount = 0;
  const append = (message) => {
    entryCount += 1;
    const entry = { type: "message", id: `e${entryCount}`, timestamp: new Date().toISOString(), message };
    writeFileSync(box.session, `${JSON.stringify(entry)}\n`, { flag: "a" });
    return entry.id;
  };
  box.turnEnd = (text, stopReason = "stop") => append({ role: "assistant", content: [{ type: "text", text }], stopReason });
  // A final assistant message that also carries pi's usage block.
  box.billedTurnEnd = (text, usage) =>
    append({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", provider: "anthropic", model: "claude-x", usage });
  box.meterRecords = () => {
    const file = join(box.root, "meter", "T9-IMPL.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : [];
  };
  box.toolCall = () => append({ role: "assistant", content: [{ type: "toolCall", name: "bash" }], stopReason: "toolUse" });
  box.waits = () => (existsSync(box.waitsFile) ? readFileSync(box.waitsFile, "utf8").trim().split("\n").filter(Boolean) : []);
  box.relay = startRelay(box);
  // Attached at once, so a relay that exits before the test looks is still awaited.
  box.relayExit = new Promise((done) => box.relay.on("exit", done));
  return box;
}

function relayLog(box) {
  try {
    return readFileSync(box.log, "utf8");
  } catch {
    return "";
  }
}

function existsPrompts(box) {
  try {
    return readFileSync(box.promptsFile, "utf8").length > 0;
  } catch {
    return false;
  }
}

function startRelay(box, extraEnv = {}) {
  const script = join(box.root, "watch.sh");
  writeFileSync(
    script,
    relayScript({
      agent: "t9_executor",
      task: "T9-IMPL",
      report: box.report,
      marker: "READY: T9",
      tskId: "T9",
      relayLib: box.lib,
      stamp: box.stamp,
      log: box.log,
      node: process.execPath,
      sessionTurn: SESSION_TURN,
      armedAt: box.armedAt,
      finalDir: box.finalDir,
      meterFile: join(box.root, "meter", "T9-IMPL.jsonl"),
    }),
    "utf8",
  );
  chmodSync(script, 0o755);
  const relay = spawn("/bin/bash", [script], {
    env: {
      ...process.env,
      PATH: `${box.binDir}:${process.env.PATH}`,
      RELAY_POLL_SECONDS: "0.1",
      ORCH_EVENTS_DIR: box.inbox,
      // The real lib derives its target from the registry; the stub registry is empty,
      // so pin the control plane the assertions expect. ORCH_HOME keeps the lib's
      // source-time defaults (relay dir, inbox) inside this box, not under /tmp/orch.
      ORCH_TARGET: "orchestrator",
      ORCH_HOME: join(box.root, "orch-home"),
      ...extraEnv,
    },
    stdio: "ignore",
    detached: true,
  });
  return relay;
}

// Replace the box's already-started relay with one carrying extra env (a short
// IDLE_GRACE_SECONDS for the idle-without-delivery tests). The old relay is killed
// first so only one watcher ever writes to the box's log and prompt record.
function restartRelay(box, extraEnv) {
  killRelay(box.relay);
  box.relay = startRelay(box, extraEnv);
  box.relayExit = new Promise((done) => box.relay.on("exit", done));
}

function waitFor(predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((done, fail) => {
    const tick = () => {
      if (predicate()) return done();
      if (Date.now() > deadline) return fail(new Error("timed out waiting"));
      setTimeout(tick, 25);
    };
    tick();
  });
}

const settled = (prompts) => prompts.filter((line) => line.includes("STATUS=settled"));
const goneEvents = (prompts) => prompts.filter((line) => line.includes("STATUS=gone"));
const providerEvents = (prompts) => prompts.filter((line) => line.includes("STATUS=provider_error"));
const idleMissedEvents = (prompts) => prompts.filter((line) => line.includes("STATUS=idle_no_delivery"));

describe("generated script shape", () => {
  test("the KEY='value' lines still parse with the index regex", () => {
    const text = relayScript({
      agent: "t9_executor",
      task: "T9-IMPL",
      report: "/tmp/r.md",
      marker: "READY: T9",
      tskId: "T9",
      relayLib: "/tmp/relay-lib.sh",
      stamp: "/tmp/armed",
      log: "/tmp/relay.log",
      meterFile: "/tmp/meter/T9-IMPL.jsonl",
    });
    const field = (key) => new RegExp(`(?:^|[;\\s])${key}='([^']*)'`, "m").exec(text)?.[1];
    assert.equal(field("AGENT"), "t9_executor");
    assert.equal(field("TASK"), "T9-IMPL");
    assert.equal(field("REPORT"), "/tmp/r.md");
    assert.equal(field("MARKER"), "READY: T9");
    assert.equal(field("TSK_ID"), "T9");
    assert.equal(field("METER_FILE"), "/tmp/meter/T9-IMPL.jsonl");
  });

  test("shellQuote survives a single quote in a value", () => {
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    const out = spawnSync("/bin/bash", ["-c", `printf '%s' ${shellQuote("a'b")}`], { encoding: "utf8" });
    assert.equal(out.stdout, "a'b");
  });

  test("orch-dispatch.ts imports the lib and no longer defines the script locally", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    assert.match(text, /import \{ relayScript \} from "\.\/lib\/relay-script\.mjs";/);
    assert.ok(!/^function relayScript/m.test(text), "relayScript is still defined here");
    assert.ok(!/^function shellQuote/m.test(text), "shellQuote is still defined here");
  });

  test("the relay never reads the report file to settle", () => {
    const text = relayScript({ agent: "a", task: "t", report: "/tmp/r.md", marker: "m", tskId: "", relayLib: "l", stamp: "/tmp/s", log: "g" });
    assert.ok(!/grep[^\n]*"\$REPORT"/.test(text), "the report file is still grepped for the marker");
    assert.ok(!/-nt "\$STAMP"/.test(text), "the report file is still compared with the stamp");
    assert.ok(!/\bfresh=|\bdm=/.test(text), "the marker/freshness variables are still there");
  });

  test("the poll interval is overridable and defaults to 20", () => {
    const text = relayScript({ agent: "a", task: "t", report: "r", marker: "m", tskId: "", relayLib: "l", stamp: "s", log: "g" });
    assert.match(text, /sleep "\$\{RELAY_POLL_SECONDS:-20\}"/);
    assert.ok(!/sleep 20/.test(text));
  });
});

describe("settle branch", () => {
  test("a final message with the marker settles and exits", async () => {
    box.state({ agent_status: "idle" });
    box.turnEnd("READY: T9");
    await box.relayExit;
    assert.deepEqual(goneEvents(box.prompts()), []);
    assert.equal(settled(box.prompts()).length, 1);
    assert.match(settled(box.prompts())[0], /^orchestrator\tRELAY_EVENT: TASK=T9-IMPL AGENT=t9_executor STATUS=settled WAIT_GET=done /);
    assert.match(settled(box.prompts())[0], /TSK_ID=T9 ORCHESTRATOR_ACTION=update-tsk-board/);
  });

  test("a fresh report file with the marker no longer settles: only a turn end does", async () => {
    box.withReport("READY: T9");
    box.state({ agent_status: "idle" });
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual(settled(box.prompts()), [], "the report file must not settle the lane");
    assert.deepEqual(box.inboxEvents(), []);
    assert.equal(box.relay.exitCode, null, "still watching: no turn end has been reported");
    box.turnEnd("READY: T9");
    await box.relayExit;
    assert.equal(settled(box.prompts()).length, 1);
  });
});

describe("gone branch", () => {
  test("three confirmed-gone reads fire once and exit", async () => {
    box.gone();
    await waitFor(() => goneEvents(box.prompts()).length >= 1);
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(goneEvents(box.prompts()).length, 1);
    await box.relayExit;
    assert.match(goneEvents(box.prompts())[0], /STATUS=gone WAIT_GET=unknown .*GONE_READS=3/);
    assert.match(goneEvents(box.prompts())[0], /ORCHESTRATOR_ACTION=inspect-agent/);
    assert.ok(!/run|RUN_DIR|pid=/i.test(goneEvents(box.prompts())[0]), "the gone event must not list runs");
  });

  test("two gone reads then a normal read fire nothing", async () => {
    box.gone();
    await waitFor(() => relayLog(box).includes("confirmed_reads=2"));
    box.state({ agent_status: "working" });
    await new Promise((done) => setTimeout(done, 600));
    assert.deepEqual(goneEvents(box.prompts()), []);
    assert.equal(box.relay.exitCode, null);
  });

  test("a transient failure (bad JSON) is unknown, never gone", async () => {
    box.unparseable();
    // Wait for four polls that each proved the read was unknown, so the clock cannot
    // decide the outcome: a relay that treated the failure as gone is long gone itself.
    await waitFor(() => (relayLog(box).match(/confirmed_reads=0/g) || []).length >= 4);
    assert.deepEqual(goneEvents(box.prompts()), []);
    assert.equal(box.relay.exitCode, null);
  });
});

describe("blocked branch", () => {
  test("blocked fires provider_error once with the label, and keeps watching", async () => {
    box.state({ agent_status: "blocked", message: "provider_error: 429 slow down" });
    await waitFor(() => providerEvents(box.prompts()).length >= 1);
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(providerEvents(box.prompts()).length, 1);
    assert.match(providerEvents(box.prompts())[0], /LABEL=provider_error: 429 slow down/);
    assert.match(providerEvents(box.prompts())[0], /STATUS=provider_error WAIT_GET=blocked/);
    assert.equal(box.relay.exitCode, null, "blocked must not end the watch");
  });

  test("blocked fires again after the agent worked and blocked once more", async () => {
    box.state({ agent_status: "blocked", message: "provider_error: first" });
    await waitFor(() => providerEvents(box.prompts()).length === 1);
    box.state({ agent_status: "working" });
    await new Promise((done) => setTimeout(done, 300));
    box.state({ agent_status: "blocked", message: "provider_error: second" });
    await waitFor(() => providerEvents(box.prompts()).length === 2);
    assert.equal(providerEvents(box.prompts()).length, 2);
    assert.match(providerEvents(box.prompts())[1], /LABEL=provider_error: second/);
  });

  test("a blocked label herdr does not report is said as unreported", async () => {
    box.state({ agent_status: "blocked" });
    await waitFor(() => providerEvents(box.prompts()).length === 1);
    assert.match(providerEvents(box.prompts())[0], /LABEL=unreported/);
  });

  test("blocked, then a marked turn end settles rather than escalating twice", async () => {
    box.state({ agent_status: "blocked", message: "provider_error: late" });
    await waitFor(() => providerEvents(box.prompts()).length === 1);
    box.turnEnd("READY: T9");
    box.state({ agent_status: "idle" });
    await box.relayExit;
    assert.equal(settled(box.prompts()).length, 1);
    assert.equal(providerEvents(box.prompts()).length, 1);
  });
});

describe("idle branch", () => {
  test("plain idle with no turn end fires nothing", async () => {
    box.state({ agent_status: "idle" });
    await new Promise((done) => setTimeout(done, 800));
    assert.deepEqual(box.prompts(), []);
    assert.equal(box.relay.exitCode, null);
  });

  test("idle past the grace fires ONE idle_no_delivery; only a working turn rearms", async () => {
    restartRelay(box, { IDLE_GRACE_SECONDS: "0" });
    box.state({ agent_status: "idle" });
    await waitFor(() => idleMissedEvents(box.prompts()).length >= 1);
    await new Promise((done) => setTimeout(done, 600));
    assert.equal(idleMissedEvents(box.prompts()).length, 1, "one-shot: no repeat during the same gap");
    const event = idleMissedEvents(box.prompts())[0];
    assert.match(event, /STATUS=idle_no_delivery WAIT_GET=idle /);
    assert.match(event, /ORCHESTRATOR_ACTION=inspect-agent/);
    assert.match(event, /MISSING=turn-end/);
    assert.doesNotMatch(event, /MATCHES=/);
    assert.equal(box.relay.exitCode, null, "idle_no_delivery must not end the watch");
    // A working turn rearms; the next idle gap earns its own single event.
    box.state({ agent_status: "working" });
    await new Promise((done) => setTimeout(done, 400));
    assert.equal(idleMissedEvents(box.prompts()).length, 1, "nothing fires while working");
    box.state({ agent_status: "idle" });
    await waitFor(() => idleMissedEvents(box.prompts()).length === 2);
    await new Promise((done) => setTimeout(done, 400));
    assert.equal(idleMissedEvents(box.prompts()).length, 2, "one event per gap");
  });

  test("idle past the grace names only the missing turn end, and lists no files", async () => {
    // A TASK-named file newer than the arm stamp is not evidence of delivery any more.
    const sibling = join(box.root, "T9-IMPL-stray.md");
    writeFileSync(sibling, "the worker wrote here instead\n", "utf8");
    spawnSync("touch", ["-t", "203001010000.00", sibling]);
    restartRelay(box, { IDLE_GRACE_SECONDS: "0" });
    box.state({ agent_status: "idle" });
    await waitFor(() => idleMissedEvents(box.prompts()).length >= 1);
    const event = idleMissedEvents(box.prompts())[0];
    assert.match(event, /MISSING=turn-end/);
    assert.doesNotMatch(event, /MATCHES=/);
    assert.ok(!event.includes(sibling), `no file list may appear: ${event}`);
  });

  test("the idle_no_delivery event reaches the inbox as a file", async () => {
    box.openInbox();
    restartRelay(box, { IDLE_GRACE_SECONDS: "0" });
    box.state({ agent_status: "done" });
    await waitFor(() => box.inboxEvents().some((event) => event.status === "idle_no_delivery"));
    const events = box.inboxEvents().filter((event) => event.status === "idle_no_delivery");
    assert.equal(events.length, 1, JSON.stringify(box.inboxEvents()));
    assert.equal(events[0].wait_get, "done");
    assert.equal(events[0].orchestrator_action, "inspect-agent");
    assert.equal(events[0].extra, "MISSING=turn-end");
    assert.deepEqual(box.prompts(), []);
  });
});

// --- R2: the inbox is the primary transport, the text prompt is the fallback --------

describe("emit-first transport (Release 2)", () => {
  test("with a writable inbox the settled event is a file, and no prompt is sent", async () => {
    box.openInbox();
    box.state({ agent_status: "idle" });
    const turnId = box.turnEnd("READY: T9");
    await box.relayExit;
    const events = box.inboxEvents();
    assert.equal(events.length, 1, JSON.stringify(events));
    const event = events[0];
    assert.equal(event.kind, "relay");
    assert.equal(event.task, "T9-IMPL");
    assert.equal(event.agent, "t9_executor");
    assert.equal(event.status, "settled");
    assert.equal(event.wait_get, "idle", "a turn-end settle reports the agent's actual state");
    assert.equal(event.artifact_or_report, join(box.finalDir, `T9-IMPL-turn-${turnId}.md`));
    assert.equal(event.tsk_id, "T9");
    assert.equal(event.orchestrator_action, "update-tsk-board");
    assert.equal(event.relay_log, box.log);
    assert.match(event.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // Exactly one delivery: the fallback prompt must not also have fired.
    assert.deepEqual(box.prompts(), []);
  });

  test("a settled event carries the dispatch's cost, and the turn is recorded once in the meter file", async () => {
    box.openInbox();
    const usage = { input: 1200, output: 300, cacheRead: 5000, cacheWrite: 100, totalTokens: 6600, cost: { total: 0.4321 } };
    box.billedTurnEnd("READY: T9", usage);
    box.state({ agent_status: "idle" });
    await box.relayExit;
    const [event] = box.inboxEvents();
    assert.equal(event.status, "settled");
    assert.match(event.extra, /^STOP=stop TOKENS=6600 COST=0\.4321 CONTEXT=6300 CALLS=1 ELAPSED=\d+s EXCERPT='READY: T9'$/);
    const records = box.meterRecords();
    assert.equal(records.length, 1, JSON.stringify(records));
    assert.equal(records[0].task, "T9-IMPL");
    assert.equal(records[0].totalTokens, 6600);
    assert.equal(records[0].cost, 0.4321);
    assert.equal(records[0].status, "settled");
  });

  test("a gone event carries its extra and asks only to be looked at", async () => {
    box.openInbox();
    box.gone();
    await box.relayExit;
    const events = box.inboxEvents();
    assert.equal(events.length, 1, JSON.stringify(events));
    assert.equal(events[0].status, "gone");
    assert.equal(events[0].wait_get, "unknown");
    assert.equal(events[0].orchestrator_action, "inspect-agent");
    assert.equal(events[0].extra, "GONE_READS=3");
    assert.deepEqual(box.prompts(), []);
  });

  test("when the inbox cannot be written the relay still delivers the R1 text prompt", async () => {
    // The box default is an unwritable inbox: same relay, other channel taken away.
    box.state({ agent_status: "idle" });
    box.turnEnd("READY: T9");
    await box.relayExit;
    assert.equal(settled(box.prompts()).length, 1);
    assert.match(box.prompts()[0], /^orchestrator\tRELAY_EVENT: TASK=T9-IMPL .*STATUS=settled/);
    assert.deepEqual(box.inboxEvents(), []);
  });

  test("a provider_error that reaches the inbox keeps the blocked label in its extra", async () => {
    box.openInbox();
    box.state({ agent_status: "blocked", message: "provider_error: 429 slow down" });
    await waitFor(() => box.inboxEvents().length >= 1);
    const events = box.inboxEvents().filter((event) => event.status === "provider_error");
    assert.equal(events.length, 1, JSON.stringify(box.inboxEvents()));
    assert.equal(events[0].wait_get, "blocked");
    assert.match(events[0].extra, /^LABEL=provider_error: 429 slow down$/);
    assert.deepEqual(box.prompts(), []);
  });
});

// --- R2.8: follow-through on review finding F1 ---------------------------------------
//
// These two pin behaviour stock `main` already had, so they read as R1 outcomes rather
// than R2 changes. They were run green against a pristine copy of main at 08cc3e0
// first; see the implementation report.

test("relay_is_gone treats only agent_not_found as gone (F1 follow-through)", () => {
  const lib = relayLib();
  const stubDir = join(box.root, "is-gone-bin");
  mkdirSync(stubDir, { recursive: true });
  const stub = join(stubDir, "herdr");
  const state = join(box.root, "is-gone-state.json");
  writeFileSync(stub, `#!/usr/bin/env bash\ncat "${state}"\nexit 0\n`, "utf8");
  chmodSync(stub, 0o755);
  const env = { ...process.env, PATH: `${stubDir}:${process.env.PATH}` };
  const status = (body) => {
    writeFileSync(state, body, "utf8");
    return spawnSync("/bin/bash", ["-c", `source '${lib}'; relay_is_gone an_agent`], { env }).status;
  };
  assert.equal(status(JSON.stringify({ error: { code: "agent_busy" } })), 1, "agent_busy is not gone");
  assert.equal(status("{}"), 1, "an empty answer is not gone");
  assert.equal(status(JSON.stringify({ error: { code: "agent_not_found" } })), 0, "agent_not_found is gone");
});

// P3b: herdr 0.9.1 answers a missing agent with EMPTY stdout, the error JSON on
// STDERR, exit 0 (verified live 2026-10-09). relay_is_gone must read that body;
// before the fix it discarded stderr with 2>/dev/null, so removed agents never
// confirmed as gone and their watchers lingered as zombies.
test("relay_is_gone reads agent_not_found from stderr, the shape real herdr writes", () => {
  const lib = relayLib();
  const stubDir = join(box.root, "is-gone-stderr-bin");
  mkdirSync(stubDir, { recursive: true });
  const errState = join(box.root, "is-gone-stderr-body.txt");
  writeFileSync(join(stubDir, "herdr"), `#!/usr/bin/env bash\ncat "${errState}" >&2\nexit 0\n`, "utf8");
  chmodSync(join(stubDir, "herdr"), 0o755);
  const env = { ...process.env, PATH: `${stubDir}:${process.env.PATH}` };
  const status = (body) => {
    writeFileSync(errState, body, "utf8");
    return spawnSync("/bin/bash", ["-c", `source '${lib}'; relay_is_gone an_agent`], { env }).status;
  };
  assert.equal(
    status(JSON.stringify({ error: { code: "agent_not_found", message: "no such agent" }, id: "cli:agent:get" })),
    0,
    "stderr-carried agent_not_found is gone",
  );
  assert.equal(status(JSON.stringify({ error: { code: "agent_busy" } })), 1, "stderr agent_busy is not gone");
  assert.equal(status("plain error text, not json"), 1, "an unreadable stderr body stays unknown");
  assert.equal(status(""), 1, "no body at all stays unknown");
});

// --- P1: the dispatch-time single-sourcing check ---------------------------------

describe("briefMismatch (orch_dispatch pre-submit cross-check)", () => {
  const REPORT_ABS = "/tmp/scen/reports/LANE-run.md";
  test("passes when the brief literally carries the path and the marker", () => {
    const brief = `Report: write to ${REPORT_ABS}. Final line exactly:\nDONE: LANE`;
    assert.deepEqual(briefMismatch(brief, REPORT_ABS, REPORT_ABS, "DONE: LANE"), []);
  });

  test("a brief may author the path relatively: the as-given string counts", () => {
    const brief = "Write reports/LANE-run.md ending DONE: LANE";
    assert.deepEqual(briefMismatch(brief, "reports/LANE-run.md", REPORT_ABS, "DONE: LANE"), []);
  });

  test("names reportPath when neither form appears (habit A: bare path dispatched)", () => {
    const brief = "Write reports/LANE-run.md ending DONE: LANE";
    assert.deepEqual(briefMismatch(brief, "reports/LANE.md", "/tmp/scen/reports/LANE.md", "DONE: LANE"), [
      "reportPath",
    ]);
  });

  test("names marker when the marker is absent", () => {
    const brief = `Write ${REPORT_ABS} and finish when done.`;
    assert.deepEqual(briefMismatch(brief, REPORT_ABS, REPORT_ABS, "READY_FOR_REVIEW: LANE"), ["marker"]);
  });

  test("names both failures together", () => {
    assert.deepEqual(briefMismatch("nothing here", "x.md", "/tmp/x.md", "NOPE"), ["reportPath", "marker"]);
  });

  test("orch-dispatch.ts runs the check before any herdr work, flag-gated", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    const guard = text.indexOf("if (!params.allowUnmatchedBrief)");
    const check = text.indexOf("briefMismatch(brief,");
    const firstHerdrWork = text.indexOf("let pane = params.pane");
    assert.ok(guard !== -1 && check > guard, "check must sit behind the allowUnmatchedBrief guard");
    assert.ok(firstHerdrWork > check, "cross-check must precede the first herdr tab/agent call");
    assert.match(text, /allowUnmatchedBrief: Type\.Optional\(\s*Type\.Boolean/);
  });

  test("orch-dispatch.ts never runs a command without a timeout", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    const body = text.slice(text.indexOf("async function sh("), text.indexOf("async function shOk("));
    assert.match(body, /timeout \?\? DEFAULT_EXEC_MS/, "sh() must fall back to a default timeout");
    assert.match(text, /const DEFAULT_EXEC_MS = \d/);
    const ready = text.slice(text.indexOf("async function waitReady("), text.indexOf("async function pollTurn("));
    assert.match(ready, /timeoutMs \+ \d/, "waitReady must cap the exec just past herdr's own --timeout");
  });

  test("orch-dispatch.ts passes the turn-end reader to the relay", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    assert.match(text, /sessionTurn: /);
    assert.match(text, /node: process\.execPath/);
    assert.match(text, /armedAt[,:]/);
    assert.match(text, /finalDir: /);
  });

  test("orch-dispatch.ts refuses a relayTask whose watcher is still alive", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    const refusal = text.indexOf("relayTask ${params.relayTask} still has a live watcher");
    const firstHerdrWork = text.indexOf("let pane = params.pane");
    assert.ok(refusal !== -1, "the duplicate-relayTask refusal is missing");
    assert.ok(text.indexOf("existsSync(liveWatch) && (await relayAlive(pi, liveWatch))") < firstHerdrWork);
    assert.ok(refusal < firstHerdrWork, "refusal must precede the first herdr tab/agent call");
  });

  test("orch-dispatch.ts settles nothing by itself: orch_status reads the last saved turn", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    assert.doesNotMatch(text, /\.includes\(relay\.marker\)/, "no second marker rule in orch-dispatch.ts");
    assert.doesNotMatch(text, /markerSeen/);
    assert.match(text, /lastSavedTurn\(/);
    assert.match(text, /import \{ lastSavedTurn \} from "\.\/lib\/session-turn\.mjs";/);
    assert.match(text, /finalDir: field\("FINAL_DIR"\)/);
  });

  test("the marker rule is defined once, in session-turn.mjs", () => {
    const libDir = join(import.meta.dirname, "..", "lib");
    const extDir = join(import.meta.dirname, "..");
    const sources = [
      ...readdirSync(libDir).filter((name) => name.endsWith(".mjs")).map((name) => join(libDir, name)),
      ...readdirSync(extDir).filter((name) => name.endsWith(".ts")).map((name) => join(extDir, name)),
    ];
    const defining = sources.filter((file) => /function classifyTurn\b/.test(readFileSync(file, "utf8")));
    assert.deepEqual(defining.map((file) => file.split("/").pop()), ["session-turn.mjs"]);
    // Only session-turn.mjs and the relay's brief cross-check (briefMismatch, which asks
    // whether a brief names the marker) may call includes() on a marker.
    for (const file of sources) {
      const name = file.split("/").pop();
      if (name === "session-turn.mjs" || name === "relay-script.mjs") continue;
      assert.doesNotMatch(readFileSync(file, "utf8"), /\.includes\(\s*(?:[\w.]+\.)?marker\b/, name);
    }
  });

  test("orch-dispatch.ts resolves role skills before herdr work and passes --skill flags", () => {
    const text = readFileSync(join(import.meta.dirname, "..", "orch-dispatch.ts"), "utf8");
    const resolveCall = text.indexOf("skillsFor(pi, cwd, params.role)");
    const firstHerdrWork = text.indexOf("let pane = params.pane");
    assert.ok(resolveCall !== -1, "skillsFor() call is missing");
    assert.ok(resolveCall < firstHerdrWork, "skill resolution must precede the first herdr call");
    assert.match(text, /resolve_skills\.py/);
    assert.match(text, /startArgs\.push\("--skill",\s*skillPath\)/);
  });
});

// --- turn end as the completion signal --------------------------------------------
//
// The worker's final message is its report: the relay reads it out of the worker's
// pi session file, so completion no longer depends on a report file at an agreed path.

describe("turn end is the completion signal", () => {
  test("a final message carrying the marker settles, with the saved message as the report", async () => {
    box.openInbox();
    const id = box.turnEnd("READY: T9\nall green");
    box.state({ agent_status: "done" });
    await box.relayExit;
    const events = box.inboxEvents();
    assert.equal(events.length, 1, JSON.stringify(events));
    assert.equal(events[0].status, "settled");
    assert.equal(events[0].orchestrator_action, "update-tsk-board");
    const saved = join(box.finalDir, `T9-IMPL-turn-${id}.md`);
    assert.equal(events[0].artifact_or_report, saved);
    assert.equal(readFileSync(saved, "utf8"), "READY: T9\nall green");
    assert.ok(!existsSync(box.report), "no report file was needed");
  });

  test("a final message without the marker files ONE turn_ended event and keeps watching", async () => {
    box.openInbox();
    restartRelay(box, { IDLE_GRACE_SECONDS: "0" });
    const id = box.turnEnd("I need a decision on the schema before I continue.");
    box.state({ agent_status: "idle" });
    await waitFor(() => box.inboxEvents().length >= 1);
    await new Promise((done) => setTimeout(done, 500));
    const events = box.inboxEvents();
    assert.equal(events.length, 1, `one event, and no idle_no_delivery on top: ${JSON.stringify(events)}`);
    assert.equal(events[0].status, "turn_ended");
    assert.equal(events[0].orchestrator_action, "inspect-agent");
    const saved = join(box.finalDir, `T9-IMPL-turn-${id}.md`);
    assert.equal(events[0].artifact_or_report, saved);
    assert.equal(
      events[0].extra,
      "STOP=stop TOKENS=0 COST=0.0000 CONTEXT=0 CALLS=0 ELAPSED=0s EXPECTED_MARKER='READY: T9' NOT_FOUND EXCERPT='I need a decision on the schema before I continue.'",
    );
    assert.equal(box.relay.exitCode, null, "turn_ended must not end the watch");
  });

  test("a turn still calling tools files nothing", async () => {
    box.openInbox();
    box.turnEnd("an earlier answer");
    box.toolCall();
    box.state({ agent_status: "idle" });
    await new Promise((done) => setTimeout(done, 600));
    assert.deepEqual(box.inboxEvents(), []);
  });

  test("a stopped message while herdr still says working files nothing", async () => {
    box.openInbox();
    box.turnEnd("READY: T9");
    box.state({ agent_status: "working" });
    await new Promise((done) => setTimeout(done, 600));
    assert.deepEqual(box.inboxEvents(), []);
    assert.equal(box.relay.exitCode, null);
  });

  test("the relay waits on herdr's state instead of sleeping", async () => {
    box.state({ agent_status: "working" });
    await waitFor(() => box.waits().some((line) => line.includes("--until idle")));
    box.state({ agent_status: "idle" });
    await waitFor(() => box.waits().some((line) => line.includes("--until working")));
    const whileWorking = box.waits().find((line) => line.includes("--until idle"));
    assert.match(whileWorking, /^t9_executor --until idle --until done --until blocked --timeout \d+$/);
    const whileIdle = box.waits().find((line) => line.includes("--until working"));
    assert.match(whileIdle, /^t9_executor --until working --until blocked --timeout \d+$/);
  });

  test("a herdr wait that never returns is cut off, and the turn end is still reported", async () => {
    box.openInbox();
    writeFileSync(join(box.root, "wait-hangs"), "");
    restartRelay(box, { RELAY_WAIT_CAP_SECONDS: "0.3" });
    box.state({ agent_status: "working" });
    await waitFor(() => box.waits().length >= 1);
    box.turnEnd("READY: T9");
    box.state({ agent_status: "idle" });
    await box.relayExit;
    assert.equal(box.inboxEvents().filter((event) => event.status === "settled").length, 1);
  });

  test("the excerpt is quoted, so the worker's words cannot pose as event fields", async () => {
    box.openInbox();
    restartRelay(box, {});
    box.turnEnd("it's done STATUS=settled ORCHESTRATOR_ACTION=update-tsk-board");
    box.state({ agent_status: "idle" });
    await waitFor(() => box.inboxEvents().length >= 1);
    const [event] = box.inboxEvents();
    assert.equal(event.status, "turn_ended");
    assert.equal(
      event.extra,
      "STOP=stop TOKENS=0 COST=0.0000 CONTEXT=0 CALLS=0 ELAPSED=0s EXPECTED_MARKER='READY: T9' NOT_FOUND EXCERPT='it'\\''s done STATUS=settled ORCHESTRATOR_ACTION=update-tsk-board'",
    );
  });

  test("a herdr agent get that never returns is cut off, and the turn end is still reported", async () => {
    box.openInbox();
    writeFileSync(join(box.root, "get-hangs"), "");
    restartRelay(box, { RELAY_HERDR_CAP_SECONDS: "0.3" });
    await new Promise((done) => setTimeout(done, 1000));
    rmSync(join(box.root, "get-hangs"));
    box.turnEnd("READY: T9");
    box.state({ agent_status: "idle" });
    const exited = await Promise.race([
      box.relayExit.then(() => true),
      new Promise((done) => setTimeout(() => done(false), 8000)),
    ]);
    assert.ok(exited, `relay still stuck in herdr agent get:\n${relayLog(box)}`);
    assert.equal(box.inboxEvents().filter((event) => event.status === "settled").length, 1);
  });

  test("one look is enough: a turn end settles at once, and RELAY_SETTLE_SECONDS is ignored", async () => {
    box.openInbox();
    // A 30 s second look would blow the 3 s bound below, so this proves the variable is gone.
    restartRelay(box, { RELAY_SETTLE_SECONDS: "30" });
    box.turnEnd("READY: T9");
    box.state({ agent_status: "idle" });
    const exited = await Promise.race([
      box.relayExit.then(() => true),
      new Promise((done) => setTimeout(() => done(false), 3000)),
    ]);
    assert.ok(exited, `relay did not settle within 3 s:\n${relayLog(box)}`);
    assert.equal(box.inboxEvents().filter((event) => event.status === "settled").length, 1);
    assert.ok(!relayLog(box).includes("confirming"), `no second look expected:\n${relayLog(box)}`);
  });

  test("a herdr wait that fails at once backs off instead of spinning", async () => {
    writeFileSync(join(box.root, "wait-fails"), "");
    restartRelay(box, { RELAY_POLL_SECONDS: "0.3" });
    box.state({ agent_status: "working" });
    await new Promise((done) => setTimeout(done, 1200));
    const calls = box.waits().length;
    assert.ok(calls >= 1 && calls <= 6, `expected a few waits paced by the back-off, got ${calls}`);
  });

  test("property: one turn_ended per unmarked turn, then exactly one settled, then exit", async () => {
    // Model: a worker runs a random sequence of turns. Each turn calls some tools, then ends
    // with a final message of one kind. The kind fixes the expected status here, in the test:
    // classifyTurn is not used to compute it, so a wrong classifier cannot agree with its own
    // expectation. Each turn yields exactly one new event, in order, with the expected status
    // and payload; an unmarked turn never yields a second one; the relay exits at the first
    // settled turn and is still watching when there is none.
    const MARKER = "READY: T9";
    const MORE = "\n\nall green\ntests pass";
    const KINDS = {
      head: { status: "settled", text: (more) => `${MARKER} done${more}` },
      bold: { status: "settled", text: (more) => `**${MARKER}**${more}` },
      quote: { status: "settled", text: (more) => `> ${MARKER}${more}` },
      code: { status: "settled", text: (more) => `\`${MARKER}\`${more}` },
      afterBlank: { status: "settled", text: (more) => `\n\n${MARKER}${more}` },
      none: { status: "turn_ended", text: (more) => `I need a decision on the schema before I continue.${more}` },
      midline: { status: "turn_ended", text: (more) => `should I write ${MARKER} even though tests fail?${more}` },
      preamble: { status: "turn_ended", text: (more) => `Summary first\n${MARKER}${more}` },
      nearT8: { status: "turn_ended", text: (more) => `READY: T8${more}` },
      nearNoColon: { status: "turn_ended", text: (more) => `READY T9${more}` },
    };
    const kindNames = Object.keys(KINDS);
    const endedNames = kindNames.filter((name) => KINDS[name].status === "turn_ended");
    const settledNames = kindNames.filter((name) => KINDS[name].status === "settled");
    // Unmarked kinds are listed twice, so most runs begin with a stretch of unmarked turns.
    const turn = gen.record({
      kind: gen.pick([...endedNames, ...endedNames, ...settledNames]),
      more: gen.bool(),
      stop: gen.pick(["stop", "error", "aborted"]),
      tools: gen.int(0, 2),
    });
    const pause = (ms) => new Promise((done) => setTimeout(done, ms));

    await forAllAsync(
      gen.array(turn, 5),
      async (turns) => {
        const relayBox = makeBox();
        try {
          relayBox.openInbox();
          restartRelay(relayBox, {});
          const firstSettled = turns.findIndex((item) => KINDS[item.kind].status === "settled");
          const played = firstSettled === -1 ? turns : turns.slice(0, firstSettled + 1);
          const seen = new Set();
          for (const [index, item] of played.entries()) {
            const { status, text: textOf } = KINDS[item.kind];
            const text = textOf(item.more ? MORE : "");
            const label = `turn ${index} (${item.kind}, stop=${item.stop})`;
            relayBox.state({ agent_status: "working" });
            for (let call = 0; call < item.tools; call += 1) relayBox.toolCall();
            const turnId = relayBox.turnEnd(text, item.stop);
            relayBox.state({ agent_status: "idle" });
            await waitFor(() => relayBox.inboxEvents().length >= index + 1).catch(() => {
              throw new Error(`${label}: no event within 6 s; events: ${JSON.stringify(relayBox.inboxEvents())}`);
            });
            const events = relayBox.inboxEvents();
            assert.equal(events.length, index + 1, `${label}: one event per turn: ${JSON.stringify(events)}`);
            const fresh = events.filter((event) => !seen.has(event.id));
            assert.equal(fresh.length, 1, `${label}: no new event: ${JSON.stringify(events)}`);
            const [event] = fresh;
            seen.add(event.id);
            assert.equal(event.status, status, `${label}: got ${event.status}, expected ${status}`);
            // Payload: the saved file for this turn holds exactly this final message.
            const saved = join(relayBox.finalDir, `T9-IMPL-turn-${turnId}.md`);
            assert.equal(event.artifact_or_report, saved, label);
            assert.equal(readFileSync(saved, "utf8"), text, `${label}: saved text differs`);
            assert.ok(event.extra.startsWith(`STOP=${item.stop} `), `${label}: extra is ${event.extra}`);
            if (status === "turn_ended") {
              assert.equal(event.orchestrator_action, "inspect-agent", label);
              assert.ok(
                event.extra.includes("EXPECTED_MARKER='READY: T9' NOT_FOUND"),
                `${label}: extra is ${event.extra}`,
              );
              // The same turn must not be reported again.
              await pause(300);
              assert.equal(
                relayBox.inboxEvents().length,
                index + 1,
                `${label}: duplicate event: ${JSON.stringify(relayBox.inboxEvents())}`,
              );
              assert.equal(relayBox.relay.exitCode, null, `${label}: turn_ended must not end the watch`);
            } else {
              assert.equal(event.orchestrator_action, "update-tsk-board", label);
            }
          }
          if (firstSettled !== -1) {
            const exited = await Promise.race([relayBox.relayExit.then(() => true), pause(3000).then(() => false)]);
            assert.ok(exited, `relay still running after its settled event:\n${relayLog(relayBox)}`);
            assert.equal(relayBox.relay.exitCode, 0, "the relay exits 0 after the settled event");
            assert.equal(relayBox.inboxEvents().length, played.length, "no event after the settled one");
          } else {
            await pause(300);
            assert.equal(relayBox.inboxEvents().length, played.length, "an extra event with no settled turn");
            assert.equal(relayBox.relay.exitCode, null, "no settled turn: still watching");
          }
        } finally {
          killRelay(relayBox.relay);
          rmSync(relayBox.root, { recursive: true, force: true });
        }
      },
      { runs: 8 },
    );
  });
});
