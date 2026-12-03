/**
 * Keep each request under the ~280 KB body limit of api.commandcode.ai. Old large tool
 * output is replaced by a short summary and a [compressed …] marker; the original stays
 * in memory and the model can fetch any part of it back with context_retrieve (see
 * lib/context-guard/guard.ts). Oversized text that cannot be compressed is trimmed (see
 * lib/context-guard/trim.ts): user messages and summaries are cut only as far as needed, on
 * whole lines, with the cut kept for later requests and retrievable by id (old observational-
 * memory reflections go first). Rewrites only the outgoing request; the session file is never
 * modified.
 *
 * PI_REQUEST_GUARD_TARGET_CHARS sets the serialized message size to shrink to
 * (default 150000, 0 disables).
 *
 * Known limits:
 * - The size covers the messages only. Pi adds the system prompt and tool declarations
 *   after this hook, and the count is UTF-16 characters, not bytes; the default leaves
 *   room for both under the ~280 KB limit, a target above ~200000 does not.
 * - Old reasoning blocks are dropped by the last-resort trim (not retrievable). A
 *   provider that pairs reasoning with tool-call ids could reject that.
 * - A session with hundreds of messages can stay above the target even with every old
 *   output collapsed (ids and structure alone); only compaction helps there.
 */

import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { guard, requestSize } from "./lib/context-guard/guard.ts";
import { retrieve } from "./lib/context-guard/retrieve.ts";
import { Store } from "./lib/context-guard/store.ts";
import { resolveTarget } from "./lib/context-guard/trim.ts";

/** Every string inside a tool-call argument value, recursively. */
function* stringsIn(value: any): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const v of value) yield* stringsIn(v);
  else if (value && typeof value === "object") for (const v of Object.values(value)) yield* stringsIn(v);
}

/**
 * Text blocks, plain-string content, bash output, tool-call argument strings and compaction and
 * branch summaries of one session entry, for finding a compressed, collapsed or cut original
 * after a reload.
 */
function* branchTexts(ctx: any): Generator<string> {
  try {
    for (const entry of ctx.sessionManager.getBranch()) {
      // Compaction and branch summaries and extension relays are session entries of their own, not messages.
      if (entry?.type === "compaction" || entry?.type === "branch_summary") {
        if (typeof entry.summary === "string") yield entry.summary;
        continue;
      }
      if (entry?.type === "custom_message") {
        if (typeof entry.content === "string") yield entry.content;
        if (Array.isArray(entry.content)) for (const block of entry.content) if (typeof block?.text === "string") yield block.text;
        continue;
      }
      if (entry?.type !== "message") continue;
      const message = entry.message;
      if (typeof message?.content === "string") yield message.content;
      if (Array.isArray(message?.content)) {
        for (const block of message.content) {
          if (typeof block?.text === "string") yield block.text;
          if (block?.type === "toolCall" && block.arguments !== undefined) yield* stringsIn(block.arguments);
        }
      }
      if (typeof message?.output === "string") yield message.output;
    }
  } catch {}
}

export default function (pi: ExtensionAPI) {
  const store = new Store();

  pi.on("context", async (event) => {
    const target = resolveTarget(process.env.PI_REQUEST_GUARD_TARGET_CHARS);
    const { messages, mode } = guard(event.messages, { target, store });
    // "over": still above the hard limit after the emergency cut, sent as it is. Logged even when nothing changed.
    const unchanged = messages === event.messages;
    if (unchanged && mode !== "over") return undefined;
    try {
      const size = requestSize(event.messages);
      const what = unchanged ? `over ${size} chars (nothing cuttable)` : `trimmed ${size} -> ${requestSize(messages)} chars`;
      appendFileSync(
        join(homedir(), ".pi", "agent", "request-guard.log"),
        `${new Date().toISOString()} pid=${process.pid} cwd=${process.cwd()} ${what} retrievals=${store.retrievals} mode=${mode}\n`,
      );
    } catch {}
    return messages === event.messages ? undefined : { messages };
  });

  pi.registerTool({
    name: "context_retrieve",
    label: "Context retrieve",
    description: "Get back text that was compressed, collapsed or cut out of earlier messages in this conversation. Pass the id from a [compressed …], [old … output …], [… N chars hidden …], [N older reflections hidden …] or [… N lines, M chars hidden …] marker. Use lines (e.g. \"120-200\", \"120-\" to the end) or grep to fetch only the part you need. Output comes back in pages of about 20000 chars; when a page ends with \"offset=N\", call again with that offset to read the rest.",
    promptGuidelines: [
      "Use context_retrieve with the id from a compressed or collapsed marker when you need text that was cut out of an earlier message; pass lines or grep to fetch only what you need, and follow the offset hint to read a long text in pages.",
      "If the conversation summary or any message says text is hidden, and the user asks about something you don't see, search the hidden text with context_retrieve (grep) before answering that you don't know.",
    ],
    parameters: Type.Object({
      id: Type.String(),
      lines: Type.Optional(Type.String()),
      grep: Type.Optional(Type.String()),
      offset: Type.Optional(Type.Number()),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const text = retrieve(params, store, () => branchTexts(ctx));
      return { content: [{ type: "text", text }], details: { id: params.id } };
    },
  });
}
