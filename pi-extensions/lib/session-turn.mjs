// "Has the worker ended its turn, and what did it say?" -- read out of the worker's own
// pi session file.
//
// This is what makes a worker's turn end its report, the way a subagent's
// final message is its result: the relay no longer depends on the worker remembering to
// write a file at an agreed path. pi always writes the session file, so a turn end cannot
// be skipped or land in the wrong folder.
//
// A turn has ended when the NEWEST message entry is an assistant message whose
// stopReason is not `toolUse` (stop, error, aborted) and which was written after the
// relay was armed. Anything else -- a pending tool call, a tool result, a prompt not yet
// answered -- is a turn in progress. Non-message entries (custom, compaction,
// model_change, ...) are metadata and never decide.
//
// The same file also answers "what has this dispatch cost so far?". pi writes token
// usage and cost into every assistant message (and into usage, compaction and
// branch_summary entries), so summing what came after the relay was armed gives the
// dispatch's cost without asking the worker anything. The figure is for analysis only:
// it is appended to a meter file and carried in the relay event, never shown to the
// worker and never used to stop or limit anything.
//
// Node built-ins only: the generated relay runs this file directly as a command.

import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** How much of the session file's end is read. A final message larger than this is not seen. */
export const TAIL_BYTES = 1_048_576;
const EXCERPT_CHARS = 200;

function entryTime(entry) {
  const iso = Date.parse(entry?.timestamp);
  if (Number.isFinite(iso)) return iso;
  const ms = entry?.message?.timestamp;
  return typeof ms === "number" ? ms : NaN;
}

const count = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * What the dispatch has cost since `sinceMs`, summed from the session file's usage
 * (JSONL `text`): `{ calls, input, output, cacheRead, cacheWrite, totalTokens, cost,
 * context, models, firstAt, lastAt }`. Counted are assistant messages that carry
 * `message.usage` (each is one call), `usage` entries of any kind, and `compaction` /
 * `branch_summary` entries that carry `usage`. `context` is the size of the prompt at
 * the newest counted assistant message (input + cacheRead + cacheWrite), 0 when there
 * is none. Missing or non-numeric figures count as 0. Never throws.
 */
export function meterSince(text, sinceMs) {
  const meter = {
    calls: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: 0,
    context: 0,
    models: [],
    firstAt: null,
    lastAt: null,
  };
  if (typeof text !== "string") return meter;
  const models = new Set();
  let contextAt = -Infinity;
  for (const line of text.split("\n")) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const at = entryTime(entry);
    if (!(at > sinceMs)) continue;
    let usage;
    let source = entry;
    if (entry.type === "message") {
      if (entry.message?.role !== "assistant") continue;
      usage = entry.message.usage;
      source = entry.message;
    } else if (["usage", "compaction", "branch_summary"].includes(entry.type)) {
      usage = entry.usage;
    }
    if (!usage || typeof usage !== "object") continue;
    const assistantCall = entry.type === "message";
    if (assistantCall) meter.calls += 1;
    meter.input += count(usage.input);
    meter.output += count(usage.output);
    meter.cacheRead += count(usage.cacheRead);
    meter.cacheWrite += count(usage.cacheWrite);
    meter.totalTokens += count(usage.totalTokens);
    meter.cost += count(usage.cost?.total);
    if (assistantCall && at >= contextAt) {
      contextAt = at;
      meter.context = count(usage.input) + count(usage.cacheRead) + count(usage.cacheWrite);
    }
    if (source.provider && source.model) models.add(`${source.provider}/${source.model}`);
    if (meter.firstAt === null || at < meter.firstAt) meter.firstAt = at;
    if (meter.lastAt === null || at > meter.lastAt) meter.lastAt = at;
  }
  meter.models = [...models].sort();
  return meter;
}

/**
 * The meter as one line of KEY=value fields, numbers only, for the relay event:
 * `TOKENS=<n> COST=<dollars, 4 decimals> CONTEXT=<n> CALLS=<n> ELAPSED=<s>s`, where
 * ELAPSED is whole seconds from `sinceMs` to the last counted entry (0 if none).
 */
export function meterLine(meter, sinceMs) {
  const elapsed = Number.isFinite(meter?.lastAt) ? Math.max(0, Math.floor((meter.lastAt - sinceMs) / 1000)) : 0;
  return (
    `TOKENS=${count(meter?.totalTokens)} COST=${count(meter?.cost).toFixed(4)} ` +
    `CONTEXT=${count(meter?.context)} CALLS=${count(meter?.calls)} ELAPSED=${elapsed}s`
  );
}

/**
 * The newest turn end in `text` (JSONL) written after `armedAtMs`, as
 * `{ id, text, stopReason }`, or null. Never throws: unreadable lines are skipped.
 */
export function lastTurnEnd(text, armedAtMs) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (!entry || entry.type !== "message") continue;
    const message = entry.message ?? {};
    if (message.role !== "assistant" || message.stopReason === "toolUse") return null;
    if (!(entryTime(entry) > armedAtMs)) return null;
    const parts = Array.isArray(message.content) ? message.content : [];
    return {
      id: String(entry.id ?? ""),
      text: parts
        .filter((part) => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join(""),
      stopReason: String(message.stopReason ?? "stop"),
    };
  }
  return null;
}

/**
 * `settled` when the final message's first non-empty line starts with the dispatched
 * marker, else `turn_ended`. Markdown emphasis or quoting before the marker is ignored.
 * Only the first line counts: a worker that quotes the marker later ("should I write
 * READY: T9 even though tests fail?") has not reported.
 */
export function classifyTurn(text, marker) {
  if (!marker) return "turn_ended";
  const first = (String(text).split("\n").find((line) => line.trim()) ?? "").trimStart();
  const bare = first.replace(/^[*_`#>-]+\s*/, "");
  return first.startsWith(marker) || bare.startsWith(marker) ? "settled" : "turn_ended";
}

/**
 * The last `bytes` of a file, starting at a line boundary: a line cut by the read is
 * dropped, a line that starts exactly at the boundary is kept.
 */
export function readSessionTail(path, bytes = TAIL_BYTES) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    // One byte before the window tells whether the window starts on a line boundary.
    const from = start > 0 ? start - 1 : 0;
    const buffer = Buffer.alloc(size - from);
    const read = readSync(fd, buffer, 0, buffer.length, from);
    const text = buffer.subarray(0, read).toString("utf8");
    if (start === 0) return text;
    const newline = text.indexOf("\n");
    return newline === -1 ? "" : text.slice(newline + 1);
  } finally {
    closeSync(fd);
  }
}

const nameSafe = (value) => String(value).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "") || "none";
const field = (value) => String(value).replace(/\s+/g, " ").trim() || "-";

/**
 * The newest saved turn of `task` in `finalDir` (as main() names them), read back and
 * classified with the same marker rule: `{ file, status, savedAt, excerpt }`, or null when
 * there is none or it cannot be read. Newest by mtime, ties broken by name. Never throws.
 */
export function lastSavedTurn(finalDir, task, marker) {
  try {
    const prefix = `${nameSafe(task)}-turn-`;
    let newest = null;
    for (const name of readdirSync(finalDir)) {
      if (!name.startsWith(prefix) || !name.endsWith(".md")) continue;
      const file = join(finalDir, name);
      let mtimeMs;
      try {
        mtimeMs = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (
        !newest ||
        mtimeMs > newest.mtimeMs ||
        (mtimeMs === newest.mtimeMs && name > newest.name)
      ) {
        newest = { name, file, mtimeMs };
      }
    }
    if (!newest) return null;
    const text = readFileSync(newest.file, "utf8");
    return {
      file: newest.file,
      status: classifyTurn(text, marker),
      savedAt: new Date(newest.mtimeMs).toISOString(),
      excerpt: text.replace(/\s+/g, " ").trim().slice(0, EXCERPT_CHARS),
    };
  } catch {
    return null;
  }
}

/**
 * Command line for the relay:
 *   node session-turn.mjs <sessionFile> <armedAtMs> <marker> <outDir> <task> [meterFile]
 * On a turn end it saves the final message to <outDir>/<task>-turn-<id>.md (once per
 * turn) and prints one line of six tab-separated, never-empty fields:
 *   <id> <settled|turn_ended> <savedFile|-> <stopReason> <meterLine> <excerpt>
 * The meter line is the dispatch's cost so far (see meterLine), read from the whole
 * session file. When `meterFile` is given and THIS call created the turn's saved file,
 * one JSON line for the turn is appended to it, so a turn is recorded once even though
 * the relay calls this on every idle tick. A meter problem goes to stderr and changes
 * neither stdout nor the exit code. Without a turn end it prints nothing. It always
 * exits 0: a reading problem is "no turn end seen", which the relay's idle watchdog
 * still covers.
 */
function main([sessionFile, armedAt, marker, outDir, task, meterFile]) {
  let end;
  try {
    end = lastTurnEnd(readSessionTail(sessionFile), Number(armedAt));
  } catch {
    return;
  }
  if (!end) return;
  const id = nameSafe(end.id);
  const status = classifyTurn(end.text, marker);
  let saved = "-";
  let created = false;
  try {
    saved = join(outDir, `${nameSafe(task)}-turn-${id}.md`);
    // Written once per turn, through a temporary file, so a reader never sees it empty
    // or half-written and a later check never rewrites what was already read.
    if (!existsSync(saved)) {
      const temp = `${saved}.${process.pid}.tmp`;
      writeFileSync(temp, end.text, "utf8");
      renameSync(temp, saved);
      created = true;
    }
  } catch (error) {
    saved = "-";
    process.stderr.write(`session-turn: could not save the final message: ${error?.message ?? error}\n`);
  }
  const since = Number(armedAt);
  let meter = meterSince("", since);
  try {
    meter = meterSince(readFileSync(sessionFile, "utf8"), since);
  } catch (error) {
    process.stderr.write(`session-turn: could not read the meter: ${error?.message ?? error}\n`);
  }
  if (meterFile && created) {
    try {
      mkdirSync(dirname(meterFile), { recursive: true });
      const { calls, input, output, cacheRead, cacheWrite, totalTokens, cost, context, models, lastAt } = meter;
      const record = {
        task,
        turn: id,
        status,
        stopReason: end.stopReason,
        armedAt: new Date(since).toISOString(),
        at: new Date(lastAt ?? Date.now()).toISOString(),
        calls,
        input,
        output,
        cacheRead,
        cacheWrite,
        totalTokens,
        // Rounded to a millionth of a dollar: a float sum of per-call costs otherwise
        // records noise such as 0.30000000000000004.
        cost: Math.round(cost * 1e6) / 1e6,
        context,
        models,
      };
      appendFileSync(meterFile, `${JSON.stringify(record)}\n`, "utf8");
    } catch (error) {
      process.stderr.write(`session-turn: could not write the meter file: ${error?.message ?? error}\n`);
    }
  }
  const fields = [id, status, saved, end.stopReason, meterLine(meter, since), end.text.slice(0, EXCERPT_CHARS)];
  process.stdout.write(`${fields.map(field).join("\t")}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
