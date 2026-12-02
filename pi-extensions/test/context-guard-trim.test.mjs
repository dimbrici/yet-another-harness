import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_TARGET_CHARS, PROTECTED_TAIL, REASONING_TRIMMED, guardMessages, resolveTarget, trimMarker } from "../lib/context-guard/trim.mjs";

const big = (n, ch = "x") => ch.repeat(n);
const tool = (n) => ({ role: "toolResult", toolCallId: "c", content: [{ type: "text", text: big(n) }] });
const asst = (n) => ({ role: "assistant", content: [{ type: "text", text: big(n) }, { type: "toolCall", id: "c", name: "t", arguments: {} }] });
const size = (m) => JSON.stringify(m).length;

describe("resolveTarget", () => {
  it("defaults when unset or invalid, honours 0 and numbers", () => {
    assert.equal(resolveTarget(undefined), DEFAULT_TARGET_CHARS);
    assert.equal(resolveTarget(" "), DEFAULT_TARGET_CHARS);
    assert.equal(resolveTarget("abc"), DEFAULT_TARGET_CHARS);
    assert.equal(resolveTarget("0"), 0);
    assert.equal(resolveTarget("12345"), 12345);
  });
});

describe("guardMessages", () => {
  it("returns the same array when it already fits or the guard is disabled", () => {
    const m = [tool(100)];
    assert.equal(guardMessages(m, 10_000), m);
    const huge = [tool(500_000)];
    assert.equal(guardMessages(huge, 0), huge);
  });

  it("shrinks the oldest large text under the target without dropping or reordering messages", () => {
    const m = [tool(80_000), asst(80_000), tool(80_000), ...Array.from({ length: PROTECTED_TAIL }, () => tool(300))];
    const out = guardMessages(m, 60_000);
    assert.ok(size(out) <= 60_000, `size ${size(out)}`);
    assert.equal(out.length, m.length);
    out.forEach((msg, i) => assert.equal(msg.role, m[i].role));
    assert.equal(out[1].content[1].type, "toolCall");
  });

  it("never touches the protected tail and does not mutate the input", () => {
    const tail = Array.from({ length: PROTECTED_TAIL }, () => tool(50_000));
    const m = [tool(100_000), ...tail];
    const before = JSON.stringify(m);
    const out = guardMessages(m, 100_000);
    assert.equal(JSON.stringify(m), before);
    tail.forEach((t, i) => assert.equal(out[1 + i], t));
  });

  it("leaves signed thinking alone while text trimming is enough", () => {
    const signed = { role: "assistant", content: [{ type: "thinking", thinking: big(50_000), thinkingSignature: "sig" }] };
    const m = [signed, tool(100_000), ...Array.from({ length: PROTECTED_TAIL }, () => tool(10))];
    const out = guardMessages(m, 60_000);
    assert.equal(out[0], signed);
    assert.ok(out[1].content[0].text.includes("client-side trim"));
  });

  it("stops without error when nothing more can be trimmed", () => {
    const m = [tool(1_000), ...Array.from({ length: PROTECTED_TAIL }, () => tool(400_000))];
    const out = guardMessages(m, 10_000);
    assert.equal(out.length, m.length);
  });
});

describe("guardMessages last resort", () => {
  const tail = () => Array.from({ length: PROTECTED_TAIL }, () => tool(10));
  const think = (n) => ({ type: "thinking", thinking: big(n), thinkingSignature: "sig" });

  it("drops old signed reasoning and keeps tool calls paired with their results", () => {
    const m = [{ role: "assistant", content: [think(60_000), { type: "toolCall", id: "c1", name: "t", arguments: { a: 1 } }] }, tool(50), ...tail()];
    const out = guardMessages(m, 20_000);
    assert.ok(size(out) <= 20_000);
    assert.deepEqual(out[0].content.map((b) => b.type), ["toolCall"]);
    assert.equal(out[1], m[1]);
  });

  it("shortens big tool-call arguments in old turns only", () => {
    const old = { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "write", arguments: { path: "f", content: big(40_000) } }] };
    const recent = { role: "assistant", content: [{ type: "toolCall", id: "c9", name: "write", arguments: { content: big(40_000) } }] };
    const m = [old, ...tail().slice(0, 5), recent];
    const out = guardMessages(m, 30_000);
    assert.equal(out[0].content[0].arguments.path, "f");
    assert.ok(out[0].content[0].arguments.content.length < 2_000);
    assert.equal(out[out.length - 1], recent);
  });

  it("keeps a reasoning-only old message non-empty", () => {
    const m = [{ role: "assistant", content: [think(60_000)] }, ...tail()];
    const out = guardMessages(m, 10_000);
    assert.equal(out[0].content[0].text, REASONING_TRIMMED);
  });
});

describe("guardMessages priorities", () => {
  const tail = () => Array.from({ length: PROTECTED_TAIL }, () => tool(10));
  const user = (text) => ({ role: "user", content: [{ type: "text", text }] });

  it("leaves user messages intact while other content can be trimmed", () => {
    const decisions = `D2: C\n${big(6_000, "a")}\nD5: option B`;
    const m = [user(decisions), tool(80_000), asst(40_000), ...tail()];
    const out = guardMessages(m, 30_000);
    assert.ok(size(out) <= 30_000, `size ${size(out)}`);
    assert.equal(out[0], m[0]);
  });

  it("trims old tool output before assistant text, even when the assistant turn is older", () => {
    const m = [asst(20_000), tool(60_000), ...tail()];
    const out = guardMessages(m, 30_000);
    assert.equal(out[0], m[0]);
    assert.notEqual(out[1], m[1]);
  });

  it("trims a user message only as a last resort, keeping its start and end", () => {
    const text = `START ${big(200_000, "a")} END-D5`;
    const m = [user(text), ...tail()];
    const out = guardMessages(m, 20_000);
    const kept = out[0].content[0].text;
    assert.ok(kept.startsWith("START"));
    assert.ok(kept.endsWith("END-D5"));
  });

  it("marks trimmed spots so the model knows the session still holds the original", () => {
    const m = [tool(80_000), ...tail()];
    const out = guardMessages(m, 10_000);
    assert.match(out[0].content[0].text, /client-side trim.*full text is still in the session/);
  });

  it("treats compaction summaries and extension relays like user messages", () => {
    const summary = { role: "compactionSummary", summary: big(20_000, "s") };
    const relay = { role: "custom", customType: "relay", content: big(20_000, "r") };
    const m = [summary, relay, tool(80_000), ...tail()];
    const out = guardMessages(m, 50_000);
    assert.ok(size(out) <= 50_000, `size ${size(out)}`);
    assert.equal(out[0], summary);
    assert.equal(out[1], relay);
  });
});

describe("text-only roles outside the message content", () => {
  const tail = () => Array.from({ length: PROTECTED_TAIL }, () => tool(10));
  const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
  const bash = (n) => ({ role: "bashExecution", command: "npm test", output: big(n), exitCode: 0, cancelled: false, truncated: false, timestamp: 1 });
  const summary = (role, n, ch = "s") => ({ role, summary: big(n, ch), tokensBefore: 1_000, timestamp: 1 });

  it("trims a 300 KB bashExecution output under the target and keeps its other fields", () => {
    const m = [bash(300_000), ...tail()];
    const out = guardMessages(m, 80_000);
    assert.ok(size(out) <= 80_000, `size ${size(out)}`);
    assert.match(out[0].output, /client-side trim/);
    assert.equal(out[0].command, "npm test");
    assert.equal(out[0].exitCode, 0);
  });

  for (const role of ["compactionSummary", "branchSummary"]) {
    it(`trims a 300 KB ${role} summary under the target`, () => {
      const m = [summary(role, 300_000), ...tail()];
      const out = guardMessages(m, 80_000);
      assert.ok(size(out) <= 80_000, `size ${size(out)}`);
      assert.match(out[0].summary, /client-side trim/);
      assert.equal(out[0].role, role);
      assert.equal(out[0].tokensBefore, 1_000);
    });
  }

  it("trims summaries only after real user messages", () => {
    const s = summary("compactionSummary", 40_000);
    const u = user(big(50_000, "u"));
    const m = [s, u, ...tail()];
    const out = guardMessages(m, 60_000);
    assert.ok(size(out) <= 60_000, `size ${size(out)}`);
    assert.equal(out[0], s);
    assert.ok(out[1].content[0].text.length < 10_000);
  });

  it("trims summaries when trimming user messages is not enough", () => {
    const s = summary("branchSummary", 40_000);
    const u = user(big(1_600, "u"));
    const m = [s, u, ...tail()];
    const out = guardMessages(m, 10_000);
    assert.ok(size(out) <= 10_000, `size ${size(out)}`);
    assert.equal(out[1], u);
    assert.match(out[0].summary, /client-side trim/);
  });
});

describe("no nested trim markers", () => {
  const tail = () => Array.from({ length: PROTECTED_TAIL }, () => tool(10));
  const sizeWith = (text) => size([{ role: "toolResult", toolCallId: "c", content: [{ type: "text", text }] }, ...tail()]);
  const count = (text) => text.split("client-side trim").length - 1;

  it("a 100k text trimmed at 4000 then 1500 carries one marker with the right hidden count", () => {
    const text4000 = `${big(2_800)}\n${trimMarker(96_000)}\n${big(1_200)}`;
    const text1500 = `${big(1_050)}\n${trimMarker(98_500)}\n${big(450)}`;
    const source = [tool(100_000), ...tail()];

    const first = guardMessages(source, sizeWith(text4000));
    assert.equal(first[0].content[0].text, text4000);

    const second = guardMessages(first, sizeWith(text1500));
    assert.equal(second[0].content[0].text, text1500);
    assert.equal(count(second[0].content[0].text), 1);
  });

  it("repeated trims down to 600 chars keep one marker and hidden = original - kept", () => {
    const source = [tool(100_000), ...tail()];
    const once = guardMessages(source, 1);
    const text = once[0].content[0].text;
    assert.equal(text, `${big(420)}\n${trimMarker(99_400)}\n${big(180)}`);
    assert.equal(count(text), 1);
  });

  it("trimming an already trimmed message again in a later call does not nest markers", () => {
    const source = [tool(100_000), ...tail()];
    const once = guardMessages(source, 1);
    const twice = guardMessages(once, 1);
    assert.equal(twice[0].content[0].text, once[0].content[0].text);
    assert.equal(count(twice[0].content[0].text), 1);
  });
});

describe("details are not sent to the model", () => {
  const tail = () => Array.from({ length: PROTECTED_TAIL }, () => tool(10));

  it("a message with huge details but small content is not trimmed", () => {
    const m = [{ role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "ok" }], details: { blob: big(500_000) } }, ...tail()];
    const out = guardMessages(m, 10_000);
    assert.equal(out, m);
  });

  it("details do not count toward the size when content is trimmed", () => {
    const details = { blob: big(50_000) };
    const m = [{ role: "toolResult", toolCallId: "c", content: [{ type: "text", text: big(100_000) }], details }, ...tail()];
    const out = guardMessages(m, 80_000);
    assert.equal(out[0].details, details);
    assert.match(out[0].content[0].text, /client-side trim/);
    assert.ok(size(out) <= 80_000, `size ${size(out)}`);
  });
});

describe("requestSize", () => {
  it("counts only what reaches the model: pi metadata is left out", async () => {
    const { requestSize } = await import("../lib/context-guard/trim.mjs");
    const bare = { role: "assistant", content: [{ type: "text", text: "hi" }] };
    const withMeta = { ...bare, usage: { input: 1, output: 2, cost: { total: 3 } }, responseId: "r".repeat(100), timestamp: 1, model: "m", api: "a", provider: "p", stopReason: "stop", details: { big: "x".repeat(1000) } };
    assert.equal(requestSize([withMeta]), requestSize([bare]));
  });

  it("still counts metadata-named keys nested inside content, such as tool arguments", async () => {
    const { requestSize } = await import("../lib/context-guard/trim.mjs");
    const call = (args) => ({ role: "assistant", content: [{ type: "toolCall", id: "c", name: "t", arguments: args }] });
    const small = requestSize([call({ a: "" })]);
    const nested = requestSize([call({ a: "", model: "x".repeat(100), details: "y".repeat(100) })]);
    assert.ok(nested - small >= 200, `nested keys counted: ${nested - small}`);
  });

  it("defaults to a 150000-char target, well under the ~280 KB body limit", () => {
    assert.equal(DEFAULT_TARGET_CHARS, 150_000);
  });
});

describe("raw string tool-call arguments", () => {
  it("are left alone by the last-resort trim: providers expect an object there", () => {
    const raw = { role: "assistant", content: [{ type: "toolCall", id: "c", name: "t", arguments: `{"partial": "${"z".repeat(40_000)}` }] };
    const m = [raw, ...Array.from({ length: PROTECTED_TAIL }, () => tool(10))];
    const out = guardMessages(m, 5_000);
    assert.equal(out[0].content[0].arguments, raw.content[0].arguments);
  });
});
