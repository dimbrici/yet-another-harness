/**
 * Reversible compression of the outgoing request. Old tool output is replaced by a short
 * summary plus a marker that names an id; context_retrieve returns the original by that id.
 * Pure apart from the store passed in. Messages are never removed, reordered or mutated.
 */
import { COMPRESSORS } from "./compress/index.mjs";
import { PROTECTED_TAIL, guardMessages, requestSize } from "./trim.mjs";
import { route } from "./router.mjs";
import { hashId } from "./store.mjs";

/** Texts shorter than this are never compressed. */
export const MIN_COMPRESS_CHARS = 2_000;
/** Tool output and tool-call string arguments longer than this are collapsed to a marker. */
export const COLLAPSE_MIN_CHARS = 300;
const HEAD_TAIL_BUDGET = 1_500;
/** Phases A and A2 stop once the request is at or below this share of the target. */
const BAND = 0.7;
/** A compressed text must come out under this share of its original length. */
const KEEP_RATIO = 0.8;

export { requestSize };
const lineCount = (text) => text.split("\n").length;

export function marker(id, kind, lineCountValue) {
  return `\n[compressed ${kind}: ${lineCountValue} lines → summary · full text: context_retrieve id=${id}]`;
}

function headTail(text) {
  const head = Math.floor(HEAD_TAIL_BUDGET * 0.7);
  const tail = HEAD_TAIL_BUDGET - head;
  return `${text.slice(0, head)}\n[…]\n${text.slice(text.length - tail)}`;
}

/**
 * Compresses one text. The kind-specific compressor is tried first; when it does nothing
 * useful, the head and tail of the text are kept instead, so nothing is cut without a marker.
 */
export function compressText(text, toolName, store, compressors = COMPRESSORS) {
  if (typeof text !== "string" || store.isForm("out", text)) return text;
  const id = hashId(text);
  const applied = store.form("out", id);
  if (applied) return applied.compressed;
  if (text.length < MIN_COMPRESS_CHARS) return text;
  const lines = lineCount(text);
  const fits = (result) => result.length < KEEP_RATIO * text.length;
  const kind = route(text, toolName);
  let result;
  if (kind !== "plain") {
    const body = compressors[kind](text);
    if (body !== text) result = body + marker(id, kind, lines);
  }
  if (result === undefined || !fits(result)) result = headTail(text) + marker(id, "plain", lines);
  if (!fits(result)) return text;
  store.remember("out", text, result);
  return result;
}

/** Replaces every string inside a tool-call argument value (recursively); same ref if none changed. */
function mapStrings(value, fn) {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((v) => { const t = mapStrings(v, fn); if (t !== v) changed = true; return t; });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(value)) { const t = mapStrings(v, fn); if (t !== v) changed = true; next[k] = t; }
    return changed ? next : value;
  }
  return value;
}

/**
 * Applies `text` to each tool-output text (toolResult text blocks, bashExecution output) and
 * `arg` to each string inside assistant tool-call arguments. Returns the same message when
 * nothing changed. Only these three places are ever rewritten.
 */
function rewriteMessage(message, { text, arg }) {
  if (message?.role === "toolResult" && Array.isArray(message.content)) {
    let changed = false;
    const content = message.content.map((block) => {
      if (block?.type !== "text" || typeof block.text !== "string") return block;
      const next = text(block.text, message.toolName);
      if (next === block.text) return block;
      changed = true;
      return { ...block, text: next };
    });
    return changed ? { ...message, content } : message;
  }
  if (message?.role === "bashExecution" && typeof message.output === "string") {
    const output = text(message.output, "bash");
    return output === message.output ? message : { ...message, output };
  }
  if (message?.role === "assistant" && Array.isArray(message.content)) {
    let changed = false;
    const content = message.content.map((block) => {
      // Only object arguments are rewritten: a string is raw partial JSON, which providers reject as an object.
      if (block?.type !== "toolCall" || block.arguments === null || typeof block.arguments !== "object") return block;
      const args = mapStrings(block.arguments, arg);
      if (args === block.arguments) return block;
      changed = true;
      return { ...block, arguments: args };
    });
    return changed ? { ...message, content } : message;
  }
  return message;
}

/** Re-applies whatever form a text got on an earlier turn, in the same role it got it. */
function stickyOne(message, store) {
  return rewriteMessage(message, {
    text: (s) => store.form("out", hashId(s))?.compressed ?? s,
    arg: (s) => store.form("arg", hashId(s))?.compressed ?? s,
  });
}

/** Phase A: compress tool output (never tool-call arguments, never a collapsed text). Built from out[i]. */
function compressOne(message, store, compressors) {
  return rewriteMessage(message, {
    text: (s, toolName) => compressText(s, toolName, store, compressors),
    arg: (s) => s,
  });
}

/** Phase A2: replace long tool output and long tool-call strings with a one-line marker. */
function collapseText(text, toolName, store) {
  const stub = `[old ${toolName || "bash"} output: ${lineCount(text)} lines, ${text.length} chars hidden · context_retrieve id=${hashId(text)}]`;
  store.remember("out", text, stub, true);
  return stub;
}

function collapseArg(text, store) {
  const stub = `[${text.length} chars hidden · context_retrieve id=${hashId(text)}]`;
  store.remember("arg", text, stub, true);
  return stub;
}

function collapseOne(message, store) {
  return rewriteMessage(message, {
    text: (s, toolName) => (s.length > COLLAPSE_MIN_CHARS ? collapseText(s, toolName, store) : s),
    arg: (s) => (s.length > COLLAPSE_MIN_CHARS ? collapseArg(s, store) : s),
  });
}

/**
 * Sets out[i] to `candidate` and returns the new total. A candidate that is `base` itself
 * means "nothing to add": whatever out[i] holds (the sticky form) stays.
 */
function apply(out, i, base, candidate, total) {
  if (candidate === base) return total;
  const delta = requestSize(candidate) - requestSize(out[i]);
  out[i] = candidate;
  return total + delta;
}

/**
 * Shrinks `messages` toward `target` serialized characters.
 *   1. Sticky: every form already chosen for a text is re-applied, even when under target.
 *   2. Above target: compress old tool output (A, oldest first) down to 0.7 × target.
 *   3. Still above: collapse old tool output and tool-call strings to markers (A2, oldest
 *      first) down to 0.7 × target. Collapsed text is retrievable, so nothing is lost.
 *   4. Still above target: the priority trim in trim.mjs (B), which may cut user messages.
 * The newest PROTECTED_TAIL messages are never touched.
 */
export function guard(messages, { target, store, compressors = COMPRESSORS } = {}) {
  if (!(target > 0)) return messages;
  const limit = Math.max(0, messages.length - PROTECTED_TAIL);
  const out = messages.map((m, i) => (i < limit ? stickyOne(m, store) : m));
  let total = requestSize(out);
  if (total > target) {
    const goal = BAND * target;
    for (let i = 0; i < limit && total > goal; i++) {
      total = apply(out, i, out[i], compressOne(out[i], store, compressors), total);
    }
    for (let i = 0; i < limit && total > goal; i++) {
      total = apply(out, i, messages[i], collapseOne(messages[i], store), total);
    }
  }
  const result = total > target ? guardMessages(out, target) : out;
  return result.some((m, i) => m !== messages[i]) ? result : messages;
}
