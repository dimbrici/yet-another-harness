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
// Node built-ins only: the generated relay runs this file directly as a command.

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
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
 *   node session-turn.mjs <sessionFile> <armedAtMs> <marker> <outDir> <task>
 * On a turn end it saves the final message to <outDir>/<task>-turn-<id>.md (once per
 * turn) and prints one line of five tab-separated, never-empty fields:
 *   <id> <settled|turn_ended> <savedFile|-> <stopReason> <excerpt>
 * Otherwise it prints nothing. It always exits 0: a reading problem is "no turn end
 * seen", which the relay's idle watchdog still covers.
 */
function main([sessionFile, armedAt, marker, outDir, task]) {
  let end;
  try {
    end = lastTurnEnd(readSessionTail(sessionFile), Number(armedAt));
  } catch {
    return;
  }
  if (!end) return;
  const id = nameSafe(end.id);
  let saved = "-";
  try {
    saved = join(outDir, `${nameSafe(task)}-turn-${id}.md`);
    // Written once per turn, through a temporary file, so a reader never sees it empty
    // or half-written and a later check never rewrites what was already read.
    if (!existsSync(saved)) {
      const temp = `${saved}.${process.pid}.tmp`;
      writeFileSync(temp, end.text, "utf8");
      renameSync(temp, saved);
    }
  } catch (error) {
    saved = "-";
    process.stderr.write(`session-turn: could not save the final message: ${error?.message ?? error}\n`);
  }
  const fields = [id, classifyTurn(end.text, marker), saved, end.stopReason, end.text.slice(0, EXCERPT_CHARS)];
  process.stdout.write(`${fields.map(field).join("\t")}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
