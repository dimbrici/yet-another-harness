// Tests for lib/session-turn.mjs: reading "did the worker end its turn, and what did
// it say?" out of a pi session file. That final message is the worker's report.
//
// Example tests pin the shapes pi really writes; property tests pin the invariants
// over arbitrary session histories (see ./property.mjs for replaying a failure).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { classifyTurn, lastSavedTurn, lastTurnEnd, meterLine, meterSince, readSessionTail } from "../lib/session-turn.mjs";
import { forAll, gen, TEXT_ALPHABET } from "./property.mjs";

const SCRIPT = join(import.meta.dirname, "..", "lib", "session-turn.mjs");
const ARMED = Date.parse("2026-12-03T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

// --- entry builders: the shapes pi writes (verified against ~/.pi/agent/sessions) ---

let nextId = 0;
const newId = () => (nextId += 1).toString(16).padStart(8, "0");

function assistant({ text = "done", stopReason = "stop", at = ARMED + 1000, extraParts = [] } = {}) {
  const content = [...extraParts, ...(text === null ? [] : [{ type: "text", text }])];
  if (stopReason === "toolUse") content.push({ type: "toolCall", id: "c1", name: "bash", arguments: {} });
  return {
    type: "message",
    id: newId(),
    parentId: null,
    timestamp: iso(at),
    message: { role: "assistant", content, stopReason, timestamp: at },
  };
}
// What pi writes under message.usage / entry.usage; cost.total is the dollar figure.
const usageOf = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0 } = {}) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});
function billed(usage, { at = ARMED + 1000, provider, model, ...rest } = {}) {
  const entry = assistant({ at, ...rest });
  entry.message.usage = usageOf(usage);
  if (provider) entry.message.provider = provider;
  if (model) entry.message.model = model;
  return entry;
}
const usageEntry = (usage, { at = ARMED + 1000, kind = "title", provider, model } = {}) => ({
  type: "usage",
  id: newId(),
  timestamp: iso(at),
  kind,
  ...(provider ? { provider } : {}),
  ...(model ? { model } : {}),
  usage: usageOf(usage),
});
const summaryEntry = (type, usage, at = ARMED + 1000) => ({
  type,
  id: newId(),
  timestamp: iso(at),
  ...(usage ? { usage: usageOf(usage) } : {}),
});
const toolResult = (at = ARMED + 1000) => ({
  type: "message",
  id: newId(),
  timestamp: iso(at),
  message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "ok" }] },
});
const user = (at = ARMED + 1000) => ({
  type: "message",
  id: newId(),
  timestamp: iso(at),
  message: { role: "user", content: [{ type: "text", text: "do the task" }] },
});
const meta = (type, at = ARMED + 1000) => ({ type, id: newId(), timestamp: iso(at), data: {} });
const jsonl = (entries) => entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";

// --- examples ---------------------------------------------------------------------

describe("lastTurnEnd: examples", () => {
  test("an assistant message that stopped is a turn end, with its text", () => {
    const end = assistant({ text: "IMPLEMENTATION_READY_FOR_REVIEW: T9\nall green" });
    const found = lastTurnEnd(jsonl([user(), assistant({ stopReason: "toolUse" }), toolResult(), end]), ARMED);
    assert.deepEqual(found, { id: end.id, text: "IMPLEMENTATION_READY_FOR_REVIEW: T9\nall green", stopReason: "stop" });
  });

  test("a turn still calling tools is not a turn end", () => {
    assert.equal(lastTurnEnd(jsonl([user(), assistant({ stopReason: "toolUse" })]), ARMED), null);
    assert.equal(lastTurnEnd(jsonl([user(), assistant({ stopReason: "toolUse" }), toolResult()]), ARMED), null);
  });

  test("a submitted prompt with no answer yet is not a turn end", () => {
    assert.equal(lastTurnEnd(jsonl([assistant(), user()]), ARMED), null);
  });

  test("a turn that ended before the relay was armed is stale", () => {
    assert.equal(lastTurnEnd(jsonl([assistant({ at: ARMED - 1 })]), ARMED), null);
    assert.equal(lastTurnEnd(jsonl([assistant({ at: ARMED })]), ARMED), null);
  });

  test("error and aborted turns are turn ends that report their stopReason", () => {
    for (const stopReason of ["error", "aborted"]) {
      const end = assistant({ text: null, stopReason });
      assert.deepEqual(lastTurnEnd(jsonl([end]), ARMED), { id: end.id, text: "", stopReason });
    }
  });

  test("thinking and tool-call parts are not part of the report text", () => {
    const end = assistant({ text: "the report", extraParts: [{ type: "thinking", thinking: "hmm" }] });
    assert.equal(lastTurnEnd(jsonl([end]), ARMED).text, "the report");
  });

  test("empty input, garbage and a torn first line never throw", () => {
    assert.equal(lastTurnEnd("", ARMED), null);
    assert.equal(lastTurnEnd("not json\n{also not", ARMED), null);
    const end = assistant();
    assert.equal(lastTurnEnd(`ssage":{"role":"assistant"}}\n${jsonl([end])}`, ARMED).id, end.id);
  });
});

describe("classifyTurn", () => {
  test("the marker on the first line settles", () => {
    assert.equal(classifyTurn("READY: T9 REPORT=/x.md\nall tests pass\n", "READY: T9"), "settled");
  });
  test("leading blank lines and markdown emphasis before the marker are allowed", () => {
    assert.equal(classifyTurn("\n  \n**READY: T9** REPORT=/x.md", "READY: T9"), "settled");
    assert.equal(classifyTurn("`READY: T9`", "READY: T9"), "settled");
  });
  test("the marker quoted later in the message does not settle", () => {
    assert.equal(classifyTurn("Tests fail.\nShould I still write READY: T9?", "READY: T9"), "turn_ended");
  });
  test("the marker mid-way through the first line does not settle", () => {
    assert.equal(classifyTurn("Should I write READY: T9 even though tests fail?", "READY: T9"), "turn_ended");
  });
  test("a final message without the marker is a plain turn end", () => {
    assert.equal(classifyTurn("I have a question before I continue.", "READY: T9"), "turn_ended");
  });
  test("an empty marker never settles", () => {
    assert.equal(classifyTurn("anything", ""), "turn_ended");
  });
});

// --- the meter: what has this dispatch cost so far? ---------------------------------

describe("meterSince: examples", () => {
  test("sums only entries written after the arm time", () => {
    const text = jsonl([
      billed({ input: 100, output: 10, cost: 1 }, { at: ARMED - 5000 }),
      billed({ input: 100, output: 10, cost: 1 }, { at: ARMED }),
      billed({ input: 20, output: 5, cacheRead: 3, cacheWrite: 2, cost: 0.25 }, { at: ARMED + 1000 }),
      billed({ input: 30, output: 7, cost: 0.5 }, { at: ARMED + 2000 }),
    ]);
    const meter = meterSince(text, ARMED);
    assert.equal(meter.calls, 2);
    assert.equal(meter.input, 50);
    assert.equal(meter.output, 12);
    assert.equal(meter.cacheRead, 3);
    assert.equal(meter.cacheWrite, 2);
    assert.equal(meter.totalTokens, 67);
    assert.equal(meter.cost, 0.75);
    assert.equal(meter.firstAt, ARMED + 1000);
    assert.equal(meter.lastAt, ARMED + 2000);
  });

  test("usage, compaction and branch_summary entries count toward totals but not as calls", () => {
    const text = jsonl([
      billed({ input: 10, cost: 0.1 }, { at: ARMED + 1000 }),
      usageEntry({ input: 5, cost: 0.05 }, { at: ARMED + 2000, kind: "some-future-kind" }),
      summaryEntry("compaction", { input: 7, cost: 0.07 }, ARMED + 3000),
      summaryEntry("branch_summary", { output: 3, cost: 0.03 }, ARMED + 4000),
      summaryEntry("compaction", null, ARMED + 5000),
      meta("custom", ARMED + 6000),
    ]);
    const meter = meterSince(text, ARMED);
    assert.equal(meter.calls, 1);
    assert.equal(meter.input, 22);
    assert.equal(meter.output, 3);
    assert.equal(meter.totalTokens, 25);
    assert.ok(Math.abs(meter.cost - 0.25) < 1e-9);
    assert.equal(meter.lastAt, ARMED + 4000);
  });

  test("context is input + cache of the newest counted assistant message", () => {
    const text = jsonl([
      billed({ input: 10, cacheRead: 100, cacheWrite: 5 }, { at: ARMED + 1000 }),
      billed({ input: 20, output: 999, cacheRead: 200, cacheWrite: 7 }, { at: ARMED + 2000 }),
      usageEntry({ input: 5000 }, { at: ARMED + 3000 }),
    ]);
    assert.equal(meterSince(text, ARMED).context, 227);
  });

  test("bad lines and missing or non-finite numbers count as 0", () => {
    const odd = billed({ input: 4 }, { at: ARMED + 1000 });
    odd.message.usage.output = "lots";
    odd.message.usage.cacheRead = null;
    delete odd.message.usage.cost;
    const text = `not json\n{"half":\n${jsonl([odd])}{"type":"usage","timestamp":"${iso(ARMED + 2000)}","usage":{"input":null}}\n`;
    const meter = meterSince(text, ARMED);
    assert.equal(meter.calls, 1);
    assert.equal(meter.input, 4);
    assert.equal(meter.output, 0);
    assert.equal(meter.cacheRead, 0);
    assert.equal(meter.cost, 0);
  });

  test("models are unique, sorted provider/model names from counted entries", () => {
    const text = jsonl([
      billed({ input: 1 }, { at: ARMED - 1, provider: "old", model: "ignored" }),
      billed({ input: 1 }, { provider: "openai", model: "gpt-z" }),
      billed({ input: 1 }, { provider: "anthropic", model: "claude-x" }),
      usageEntry({ input: 1 }, { provider: "anthropic", model: "claude-x" }),
      billed({ input: 1 }),
    ]);
    assert.deepEqual(meterSince(text, ARMED).models, ["anthropic/claude-x", "openai/gpt-z"]);
  });

  test("an assistant message with no usage is not a call", () => {
    assert.equal(meterSince(jsonl([assistant()]), ARMED).calls, 0);
  });

  test("empty and non-string input give zeros", () => {
    const zero = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, context: 0, models: [], firstAt: null, lastAt: null };
    assert.deepEqual(meterSince("", ARMED), zero);
    for (const bad of [undefined, null, 42, {}, []]) assert.deepEqual(meterSince(bad, ARMED), zero);
  });
});

describe("meterSince: properties", () => {
  const usageGen = gen.record({
    input: gen.int(0, 5000),
    output: gen.int(0, 5000),
    cacheRead: gen.int(0, 5000),
    cacheWrite: gen.int(0, 5000),
    cents: gen.int(0, 500),
  });
  const counted = gen.record({
    usage: usageGen,
    form: gen.pick(["assistant", "usage", "compaction", "branch_summary"]),
    offset: gen.int(-3000, 3000),
  });

  test("totals equal the sum of the per-entry usage written after the arm time", () => {
    forAll(gen.array(counted, 15), (items) => {
      const entries = items.map(({ usage, form, offset }) => {
        const u = { ...usage, cost: usage.cents / 100 };
        const at = ARMED + offset;
        if (form === "assistant") return billed(u, { at });
        if (form === "usage") return usageEntry(u, { at });
        return summaryEntry(form, u, at);
      });
      const live = items.filter((item) => ARMED + item.offset > ARMED);
      const sum = (key) => live.reduce((total, item) => total + item.usage[key], 0);
      const meter = meterSince(jsonl(entries), ARMED);
      assert.equal(meter.input, sum("input"));
      assert.equal(meter.output, sum("output"));
      assert.equal(meter.cacheRead, sum("cacheRead"));
      assert.equal(meter.cacheWrite, sum("cacheWrite"));
      assert.equal(meter.totalTokens, sum("input") + sum("output") + sum("cacheRead") + sum("cacheWrite"));
      assert.equal(meter.calls, live.filter((item) => item.form === "assistant").length);
      assert.ok(Math.abs(meter.cost - sum("cents") / 100) < 1e-6);
    });
  });

  test("arbitrary text never throws and always returns finite totals", () => {
    forAll(gen.string(TEXT_ALPHABET, 400), (text) => {
      const meter = meterSince(text, ARMED);
      assert.ok([meter.calls, meter.input, meter.output, meter.totalTokens, meter.cost, meter.context].every(Number.isFinite));
    });
  });
});

describe("meterLine", () => {
  test("one line of KEY=value fields with cost to four decimals and whole elapsed seconds", () => {
    const meter = { calls: 3, totalTokens: 1234, cost: 0.12345, context: 777, lastAt: ARMED + 61_900 };
    assert.equal(meterLine(meter, ARMED), "TOKENS=1234 COST=0.1235 CONTEXT=777 CALLS=3 ELAPSED=61s");
  });
  test("with nothing counted it is all zeros", () => {
    assert.equal(meterLine(meterSince("", ARMED), ARMED), "TOKENS=0 COST=0.0000 CONTEXT=0 CALLS=0 ELAPSED=0s");
  });
});

// --- properties -------------------------------------------------------------------

const ROLES_MIDTURN = ["toolUse-assistant", "toolResult", "user"];
const META_TYPES = ["custom", "custom_message", "model_change", "thinking_level_change", "compaction", "session_info"];

// An arbitrary history: any mix of entries, all after the arm time.
const anyEntry = gen.oneOf(
  (rand) => assistant({ text: gen.string(TEXT_ALPHABET)(rand), stopReason: gen.pick(["stop", "toolUse", "error", "aborted"])(rand) }),
  () => toolResult(),
  () => user(),
  (rand) => meta(gen.pick(META_TYPES)(rand)),
);
const history = gen.array(anyEntry, 12);

describe("lastTurnEnd: properties", () => {
  test("a history ending mid-turn never reports a turn end", () => {
    forAll(gen.record({ prefix: history, tail: gen.pick(ROLES_MIDTURN) }), ({ prefix, tail }) => {
      const last = tail === "toolUse-assistant" ? assistant({ stopReason: "toolUse" }) : tail === "user" ? user() : toolResult();
      assert.equal(lastTurnEnd(jsonl([...prefix, last]), ARMED), null);
    });
  });

  test("the newest stopped assistant message wins over any earlier history", () => {
    forAll(
      gen.record({ prefix: history, text: gen.string(TEXT_ALPHABET), stopReason: gen.pick(["stop", "error", "aborted"]) }),
      ({ prefix, text, stopReason }) => {
        const end = assistant({ text, stopReason });
        assert.deepEqual(lastTurnEnd(jsonl([...prefix, end]), ARMED), { id: end.id, text, stopReason });
      },
    );
  });

  test("metadata entries after a turn end never change the answer", () => {
    forAll(gen.record({ prefix: history, after: gen.array(gen.pick(META_TYPES), 6) }), ({ prefix, after }) => {
      const end = assistant();
      const bare = lastTurnEnd(jsonl([...prefix, end]), ARMED);
      const withMeta = lastTurnEnd(jsonl([...prefix, end, ...after.map((type) => meta(type))]), ARMED);
      assert.deepEqual(withMeta, bare);
    });
  });

  test("a turn end at or before the arm time is never reported, whatever came before", () => {
    forAll(gen.record({ prefix: history, before: gen.int(0, 10_000_000) }), ({ prefix, before }) => {
      assert.equal(lastTurnEnd(jsonl([...prefix, assistant({ at: ARMED - before })]), ARMED), null);
    });
  });

  test("text of any shape round-trips exactly, split across parts in order", () => {
    forAll(gen.array(gen.string(TEXT_ALPHABET), 4), (parts) => {
      const end = assistant({ text: null, extraParts: parts.map((text) => ({ type: "text", text })) });
      assert.equal(lastTurnEnd(jsonl([end]), ARMED).text, parts.join(""));
    });
  });

  test("any input whatsoever returns null or a turn end, and never throws", () => {
    forAll(gen.string(TEXT_ALPHABET, 400), (text) => {
      const found = lastTurnEnd(text, ARMED);
      assert.ok(found === null || typeof found.id === "string");
    });
  });
});

describe("classifyTurn: properties", () => {
  const markerGen = gen.string("ABC:_9", 12);
  test("a first line that starts with the marker always settles", () => {
    forAll(gen.record({ after: gen.string(TEXT_ALPHABET), marker: markerGen }), ({ after, marker }) => {
      if (!marker.trim()) return;
      assert.equal(classifyTurn(marker + after, marker), "settled");
    });
  });
  test("a marker that only appears after the first line never settles", () => {
    forAll(
      gen.record({ first: gen.string("abcxyz .,?"), rest: gen.string(TEXT_ALPHABET), marker: markerGen }),
      ({ first, rest, marker }) => {
        if (!marker.trim() || !first.trim()) return;
        assert.equal(classifyTurn(`${first}\n${rest}${marker}`, marker), "turn_ended");
      },
    );
  });
});

// --- the last saved turn, as orch_status reads it ----------------------------------

describe("lastSavedTurn", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "last-saved-turn-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Writes a saved turn file and stamps its mtime (seconds since the epoch).
  const saved = (name, text, mtimeSec) => {
    const file = join(dir, name);
    writeFileSync(file, text, "utf8");
    utimesSync(file, mtimeSec, mtimeSec);
    return file;
  };

  test("no folder at all is null, not an error", () => {
    assert.equal(lastSavedTurn(join(dir, "missing"), "T9", "READY: T9"), null);
  });

  test("an empty folder is null", () => {
    assert.equal(lastSavedTurn(dir, "T9", "READY: T9"), null);
  });

  test("picks the newest of two saved turns of the task", () => {
    saved("T9-turn-old.md", "READY: T9 first", 1_000_000_000);
    const newest = saved("T9-turn-new.md", "READY: T9 second", 1_000_000_100);
    const found = lastSavedTurn(dir, "T9", "READY: T9");
    assert.equal(found.file, newest);
    assert.equal(found.excerpt, "READY: T9 second");
    assert.equal(found.savedAt, new Date(1_000_000_100 * 1000).toISOString());
  });

  test("a message that starts with the marker, bolded, is settled", () => {
    saved("T9-turn-a.md", "**READY: T9** done", 1_000_000_000);
    assert.equal(lastSavedTurn(dir, "T9", "READY: T9").status, "settled");
  });

  test("a question quoting the marker on line 1 is turn_ended", () => {
    saved("T9-turn-a.md", "should I write READY: T9?", 1_000_000_000);
    assert.equal(lastSavedTurn(dir, "T9", "READY: T9").status, "turn_ended");
  });

  test("the marker only on a later line is turn_ended", () => {
    saved("T9-turn-a.md", "I need a decision.\nREADY: T9 once you answer", 1_000_000_000);
    assert.equal(lastSavedTurn(dir, "T9", "READY: T9").status, "turn_ended");
  });

  test("files of another task are ignored, even when newer", () => {
    const mine = saved("T9-turn-a.md", "READY: T9", 1_000_000_000);
    saved("OTHER-turn-b.md", "READY: OTHER", 1_000_000_500);
    saved("T9-IMPL-turn-c.md", "READY: T9-IMPL", 1_000_000_600);
    assert.equal(lastSavedTurn(dir, "T9", "READY: T9").file, mine);
  });

  test("the excerpt is the first 200 characters with whitespace collapsed", () => {
    saved("T9-turn-a.md", `first\n\n   line\tof text ${"x".repeat(300)}`, 1_000_000_000);
    const { excerpt } = lastSavedTurn(dir, "T9", "READY: T9");
    assert.equal(excerpt.length, 200);
    assert.ok(excerpt.startsWith("first line of text xxx"));
    assert.ok(!/\s{2}|\n|\t/.test(excerpt));
  });
});

// --- the tail read and the command line the relay calls ---------------------------

describe("readSessionTail and the CLI", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "session-turn-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a tail read drops the torn first line and keeps whole entries", () => {
    const end = assistant({ text: "x".repeat(50) });
    const file = join(dir, "s.jsonl");
    writeFileSync(file, jsonl([user(), toolResult(), end]));
    const tail = readSessionTail(file, JSON.stringify(end).length + 20);
    assert.equal(lastTurnEnd(tail, ARMED).id, end.id);
    assert.ok(tail.split("\n").filter(Boolean).every((line) => JSON.parse(line)));
  });

  test("property: any tail size finds the turn end when the whole entry fits", () => {
    const end = assistant({ text: "the report" });
    const file = join(dir, "p.jsonl");
    writeFileSync(file, jsonl([user(), assistant({ stopReason: "toolUse" }), toolResult(), end]));
    const fits = JSON.stringify(end).length + 1;
    forAll(gen.int(1, 4000), (bytes) => {
      const found = lastTurnEnd(readSessionTail(file, bytes), ARMED);
      if (bytes >= fits) assert.equal(found?.id, end.id);
      else assert.equal(found, null);
    });
  });

  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  test("CLI on a turn end saves the final message and prints one tab-separated line", () => {
    const end = assistant({ text: "READY: T9\nline two\twith tab" });
    const file = join(dir, "s.jsonl");
    writeFileSync(file, jsonl([user(), end]));
    const out = cli(file, String(ARMED), "READY: T9", dir, "T9-IMPL");
    assert.equal(out.status, 0, out.stderr);
    const [id, status, final, stop, meter, excerpt] = out.stdout.trimEnd().split("\t");
    assert.match(meter, /^TOKENS=0 COST=0\.0000 /);
    assert.equal(id, end.id);
    assert.equal(status, "settled");
    assert.equal(final, join(dir, `T9-IMPL-turn-${end.id}.md`));
    assert.equal(readFileSync(final, "utf8"), "READY: T9\nline two\twith tab");
    assert.equal(stop, "stop");
    assert.equal(excerpt, "READY: T9 line two with tab");
  });

  test("CLI saves a turn's final message once and never rewrites it", () => {
    const end = assistant({ text: "READY: T9 first" });
    const file = join(dir, "once.jsonl");
    writeFileSync(file, jsonl([user(), end]));
    const first = cli(file, String(ARMED), "READY: T9", dir, "T9").stdout.split("\t")[2];
    writeFileSync(first, "what the Orchestrator already read");
    const again = cli(file, String(ARMED), "READY: T9", dir, "T9").stdout.split("\t")[2];
    assert.equal(again, first);
    assert.equal(readFileSync(first, "utf8"), "what the Orchestrator already read");
  });

  test("CLI leaves no temporary file behind in the turns folder", () => {
    const file = join(dir, "tmp.jsonl");
    writeFileSync(file, jsonl([user(), assistant({ text: "READY: T9" })]));
    const out = join(dir, "turns");
    mkdirSync(out);
    cli(file, String(ARMED), "READY: T9", out, "T9");
    assert.deepEqual(readdirSync(out).filter((name) => !name.endsWith(".md")), []);
  });

  test("CLI prints nothing when no turn has ended, or the file is missing", () => {
    const file = join(dir, "s.jsonl");
    writeFileSync(file, jsonl([user(), assistant({ stopReason: "toolUse" })]));
    assert.equal(cli(file, String(ARMED), "M", dir, "T").stdout, "");
    assert.equal(cli(join(dir, "missing.jsonl"), String(ARMED), "M", dir, "T").stdout, "");
  });

  describe("the meter on the command line", () => {
    const FINAL_AT = ARMED + 90_000;
    const session = (...extra) => [
      user(),
      billed({ input: 100, output: 20, cacheRead: 50, cacheWrite: 10, cost: 0.5 }, { at: ARMED + 30_000, provider: "anthropic", model: "claude-x", stopReason: "toolUse" }),
      toolResult(ARMED + 31_000),
      billed({ input: 200, output: 30, cacheRead: 60, cacheWrite: 5, cost: 0.25 }, { at: FINAL_AT, provider: "anthropic", model: "claude-x", text: "READY: T9" }),
      ...extra,
    ];
    const meterFile = () => join(dir, "meter", "T9.jsonl");
    const records = () => readFileSync(meterFile(), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));

    test("the meter field is numbers only, and matches the session", () => {
      const file = join(dir, "m.jsonl");
      writeFileSync(file, jsonl(session()));
      const fields = cli(file, String(ARMED), "READY: T9", dir, "T9").stdout.trimEnd().split("\t");
      assert.match(fields[4], /^TOKENS=\d+ COST=\d+\.\d{4} CONTEXT=\d+ CALLS=\d+ ELAPSED=\d+s$/);
      assert.equal(fields[4], "TOKENS=475 COST=0.7500 CONTEXT=265 CALLS=2 ELAPSED=90s");
    });

    test("a turn is recorded once, however often the relay checks", () => {
      const file = join(dir, "m.jsonl");
      writeFileSync(file, jsonl(session()));
      for (let i = 0; i < 2; i += 1) {
        const out = cli(file, String(ARMED), "READY: T9", dir, "T9", meterFile());
        assert.equal(out.status, 0, out.stderr);
      }
      const [record, ...rest] = records();
      assert.deepEqual(rest, []);
      assert.equal(record.task, "T9");
      assert.equal(record.status, "settled");
      assert.equal(record.stopReason, "stop");
      assert.equal(record.armedAt, iso(ARMED));
      assert.equal(record.at, iso(FINAL_AT));
      assert.equal(record.calls, 2);
      assert.equal(record.input, 300);
      assert.equal(record.output, 50);
      assert.equal(record.cacheRead, 110);
      assert.equal(record.cacheWrite, 15);
      assert.equal(record.totalTokens, 475);
      assert.equal(record.cost, 0.75);
      assert.equal(record.context, 265);
      assert.deepEqual(record.models, ["anthropic/claude-x"]);
      assert.equal(typeof record.turn, "string");
    });

    test("a second turn adds a second record", () => {
      const file = join(dir, "m.jsonl");
      writeFileSync(file, jsonl(session()));
      cli(file, String(ARMED), "READY: T9", dir, "T9", meterFile());
      writeFileSync(file, jsonl(session(billed({ input: 1, cost: 0.01 }, { at: ARMED + 120_000, text: "one more question" }))));
      cli(file, String(ARMED), "READY: T9", dir, "T9", meterFile());
      const all = records();
      assert.equal(all.length, 2);
      assert.equal(all[1].status, "turn_ended");
      assert.equal(all[1].calls, 3);
      assert.notEqual(all[0].turn, all[1].turn);
    });

    test("the recorded cost is rounded to a millionth of a dollar, so sums carry no float noise", () => {
      const file = join(dir, "m.jsonl");
      const calls = [0.1, 0.2].map((cost, i) => billed({ input: 1, cost }, { at: ARMED + 1000 * (i + 1), stopReason: "toolUse" }));
      writeFileSync(file, jsonl([user(), ...calls, assistant({ text: "READY: T9", at: ARMED + 3000 })]));
      cli(file, String(ARMED), "READY: T9", dir, "T9", meterFile());
      assert.equal(records()[0].cost, 0.3);
    });

    test("no meterFile argument creates no file", () => {
      const file = join(dir, "m.jsonl");
      writeFileSync(file, jsonl(session()));
      cli(file, String(ARMED), "READY: T9", dir, "T9");
      assert.deepEqual(readdirSync(dir).filter((name) => name === "meter"), []);
    });

    test("a meter file that cannot be written changes neither stdout nor the exit code", () => {
      const file = join(dir, "m.jsonl");
      writeFileSync(file, jsonl(session()));
      const blocker = join(dir, "blocker");
      writeFileSync(blocker, "a file, not a folder");
      const out = cli(file, String(ARMED), "READY: T9", dir, "T9", join(blocker, "T9.jsonl"));
      assert.equal(out.status, 0);
      assert.equal(out.stdout.trimEnd().split("\t").length, 6);
      assert.match(out.stderr, /meter/);
    });
  });

  test("CLI property: the printed line always has six non-empty fields", () => {
    const file = join(dir, "c.jsonl");
    forAll(
      gen.record({ text: gen.string(TEXT_ALPHABET), stopReason: gen.pick(["stop", "error", "aborted"]) }),
      ({ text, stopReason }) => {
        writeFileSync(file, jsonl([assistant({ text, stopReason })]));
        const fields = cli(file, String(ARMED), "READY", dir, "T").stdout.replace(/\n$/, "").split("\t");
        assert.equal(fields.length, 6);
        assert.ok(fields.every((field) => field.length > 0 && !field.includes("\n")), JSON.stringify(fields));
      },
      { runs: 25 },
    );
  });
});
