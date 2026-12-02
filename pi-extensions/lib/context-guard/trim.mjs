/**
 * Pure logic for the request-size guard.
 *
 * api.commandcode.ai answers `read ECONNRESET` to every request whose body is about
 * 280 KB or more, however often it is retried, so an agent whose context grows past that
 * (long tool outputs) dies on a retry loop. This shrinks the oldest large text before
 * the request is sent. Messages are never removed or reordered, so every tool call keeps
 * its result. The session file is never modified.
 */

export const DEFAULT_TARGET_CHARS = 150_000;
/** Newest messages left untouched: the model needs its latest turn and tool results intact. */
export const PROTECTED_TAIL = 6;
/** Text blocks shorter than this are never worth trimming. */
export const MIN_TRIM_CHARS = 1_500;

/**
 * Fields pi keeps on a message for the UI and accounting, never sent to the model. Counting
 * them overstated a 724-message session by about 300K chars (usage, responseId, details).
 */
const UNSENT_KEYS = new Set(["details", "usage", "responseId", "timestamp", "model", "api", "provider", "stopReason", "errorMessage"]);

/** Drops UNSENT_KEYS from a message's own top level only: the same names inside content (tool arguments) are sent. */
function sentPart(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return message;
  const out = {};
  for (const [k, v] of Object.entries(message)) if (!UNSENT_KEYS.has(k)) out[k] = v;
  return out;
}

/** Size of what the model receives, as the guard counts it: a message or a list of messages. */
export const requestSize = (value) =>
  JSON.stringify(Array.isArray(value) ? value.map(sentPart) : sentPart(value)).length;
const size = requestSize;

/** Placeholder that keeps an assistant message non-empty after its reasoning is removed. */
export const REASONING_TRIMMED = "[earlier reasoning trimmed to fit the request size limit]";

export function resolveTarget(raw) {
  if (raw === undefined || String(raw).trim() === "") return DEFAULT_TARGET_CHARS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_TARGET_CHARS;
}

/**
 * Says plainly that the cut was made by the client, so the model does not treat the gap as
 * something the user or a tool left out.
 */
const MARKER_PRE = "[... ";
const MARKER_POST = " chars hidden here by a client-side trim to fit the request size limit; the full text is still in the session. Re-read the source or ask if you need it ...]";

export function trimMarker(chars) {
  return `${MARKER_PRE}${chars}${MARKER_POST}`;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Matches the marker written by trimMarker, with its hidden count captured. */
const MARKER_RE = new RegExp(`\\n${escapeRegExp(MARKER_PRE)}(\\d+)${escapeRegExp(MARKER_POST)}\\n`);

/**
 * Keeps `keep` chars of `text` (70% head, 30% tail) around one marker. Text that already holds
 * a marker from an earlier, larger trim is re-cut around that marker, so the result still has a
 * single marker whose count covers everything hidden so far.
 */
function trimText(text, keep) {
  const found = MARKER_RE.exec(text);
  const head = found ? text.slice(0, found.index) : "";
  const tail = found ? text.slice(found.index + found[0].length) : "";
  const visible = found ? head.length + tail.length : text.length;
  if (visible <= keep + 200) return text;
  const headKeep = Math.ceil(keep * 0.7);
  const tailKeep = keep - headKeep;
  if (!found) {
    return `${text.slice(0, headKeep)}\n${trimMarker(text.length - keep)}\n${text.slice(text.length - tailKeep)}`;
  }
  const prevHidden = Number(found[1]);
  const newHead = head.slice(0, headKeep);
  const newTail = tail.slice(Math.max(0, tail.length - tailKeep));
  const removed = visible - newHead.length - newTail.length;
  return `${newHead}\n${trimMarker(prevHidden + removed)}\n${newTail}`;
}

function trimBlock(block, keep) {
  if (block?.type === "text" && typeof block.text === "string" && block.text.length >= MIN_TRIM_CHARS) {
    const text = trimText(block.text, keep);
    return text === block.text ? block : { ...block, text };
  }
  if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking.length >= MIN_TRIM_CHARS) {
    // Providers may verify a thinking signature, so leave signed thinking alone.
    if (block.thinkingSignature || block.signature) return block;
    const thinking = trimText(block.thinking, keep);
    return thinking === block.thinking ? block : { ...block, thinking };
  }
  return block;
}

/** Shortens long strings inside tool-call arguments (file bodies, patches) of an old turn. */
function trimArguments(value, keep) {
  if (typeof value === "string") return value.length >= MIN_TRIM_CHARS ? trimText(value, keep) : value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((v) => { const t = trimArguments(v, keep); if (t !== v) changed = true; return t; });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(value)) { const t = trimArguments(v, keep); if (t !== v) changed = true; next[k] = t; }
    return changed ? next : value;
  }
  return value;
}

/** Last resort for an old assistant turn: drop reasoning blocks and shorten tool-call arguments. */
function dropReasoning(message, keep) {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  let content = message.content.flatMap((block) => {
    if (block?.type === "thinking") { changed = true; return []; }
    // Only object arguments: a raw string (partial JSON from an aborted stream) is left whole.
    if (block?.type === "toolCall" && block.arguments && typeof block.arguments === "object") {
      const args = trimArguments(block.arguments, keep);
      if (args !== block.arguments) { changed = true; return [{ ...block, arguments: args }]; }
    }
    return [block];
  });
  if (!changed) return message;
  if (content.length === 0) content = [{ type: "text", text: REASONING_TRIMMED }];
  return { ...message, content };
}

/** Roles whose text lives in a plain string field rather than in `content`. */
const TEXT_FIELD = new Map([
  ["bashExecution", "output"],
  ["compactionSummary", "summary"],
  ["branchSummary", "summary"],
]);

function trimMessage(message, keep) {
  const field = TEXT_FIELD.get(message.role);
  if (field) {
    const text = message[field];
    if (typeof text !== "string" || text.length < MIN_TRIM_CHARS) return message;
    const next = trimText(text, keep);
    return next === text ? message : { ...message, [field]: next };
  }
  if (typeof message.content === "string") {
    return message.content.length >= MIN_TRIM_CHARS ? { ...message, content: trimText(message.content, keep) } : message;
  }
  if (!Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((block) => {
    const next = trimBlock(block, keep);
    if (next !== block) changed = true;
    return next;
  });
  return changed ? { ...message, content } : message;
}

/** Output of commands and tools: bulky, and the model can run the tool again. */
const TOOL_OUTPUT_ROLES = new Set(["toolResult", "bashExecution"]);
const isToolOutput = (m) => TOOL_OUTPUT_ROLES.has(m?.role);
const isAssistant = (m) => m?.role === "assistant";
const SUMMARY_ROLES = new Set(["compactionSummary", "branchSummary"]);
const isSummary = (m) => SUMMARY_ROLES.has(m?.role);
/**
 * Everything else (user, custom relays, unknown roles) carries decisions or memory the model
 * cannot get back, so it is cut only as a last resort.
 */
const isUser = (m) => !isToolOutput(m) && !isAssistant(m) && !isSummary(m);

/**
 * Trim passes, cheapest loss first. Old tool output goes before the assistant's own words,
 * reasoning before final assistant text, the user's messages only as a last resort because
 * they carry decisions the model cannot recover, and summaries last of all.
 */
const PASSES = [
  { applies: isToolOutput, keep: 4_000, trim: trimMessage },
  { applies: isToolOutput, keep: 1_500, trim: trimMessage },
  { applies: isToolOutput, keep: 600, trim: trimMessage },
  { applies: isAssistant, keep: 4_000, trim: trimMessage },
  { applies: isAssistant, keep: 600, trim: dropReasoning },
  { applies: isAssistant, keep: 1_500, trim: trimMessage },
  { applies: isAssistant, keep: 600, trim: trimMessage },
  { applies: isUser, keep: 8_000, trim: trimMessage },
  { applies: isUser, keep: 3_000, trim: trimMessage },
  { applies: isSummary, keep: 8_000, trim: trimMessage },
  { applies: isSummary, keep: 3_000, trim: trimMessage },
];

/**
 * Returns `messages` unchanged when they already fit `targetChars`, otherwise a copy shrunk
 * pass by pass (see PASSES), oldest message first within each pass, outside the protected
 * tail, until it fits or nothing is left to trim. Messages are never removed or reordered.
 */
export function guardMessages(messages, targetChars = DEFAULT_TARGET_CHARS) {
  if (!Number.isFinite(targetChars) || targetChars <= 0) return messages;
  let total = size(messages);
  if (total <= targetChars) return messages;
  const out = messages.slice();
  const limit = Math.max(0, out.length - PROTECTED_TAIL);
  for (const pass of PASSES) {
    for (let i = 0; i < limit && total > targetChars; i++) {
      if (!pass.applies(out[i])) continue;
      const next = pass.trim(out[i], pass.keep);
      if (next === out[i]) continue;
      total += size(next) - size(out[i]);
      out[i] = next;
    }
    if (total <= targetChars) break;
  }
  return out;
}
