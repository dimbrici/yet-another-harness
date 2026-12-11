/**
 * The write rules for `.planning/ledger/`, with no pi dependency so they run anywhere
 * Node does. The tool entry (../ledger-update.ts) only registers the tool and calls this.
 *
 * Two operations, and no others:
 *   create  a new file with the given body; refused if the file already exists.
 *   append  a `## <heading>` section and body at the end of an existing file; refused if
 *           the file does not exist. Existing bytes are never touched.
 * There is no rewrite, edit or delete, so a ledger file can only grow.
 *
 * Context-guard markers are refused. A context-guard trim replaces old tool output with a
 * placeholder that names a retrieval id; a model that copied such a placeholder into a
 * write once overwrote real files. A refusal writes nothing and says what to do instead.
 */

import { appendFileSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type LedgerOperation = "create" | "append";

export interface LedgerRequest {
  cwd: string;
  operation: LedgerOperation;
  file: string;
  heading?: string;
  body: string;
}

export interface LedgerResult {
  file: string;
  operation: LedgerOperation;
  size: number;
}

/** A refusal: the write did not happen, and the message says what to do instead. */
export class LedgerRefusal extends Error {
  constructor(message: string) {
    super(`ledger_update refused: ${message} Nothing was written.`);
    this.name = "LedgerRefusal";
  }
}

const LEDGER_DIR = [".planning", "ledger"];

const MARKERS = [/context_retrieve id=[0-9a-f]{10}/, /chars hidden here by a client-side trim/];

// Control characters, including NUL and newline: a file name carrying one is never a
// plain name, and a newline would split the name across two lines in any listing.
const CONTROL = /[\x00-\x1f\x7f]/;

function checkFileName(file: string): void {
  const plain =
    file.endsWith(".md") &&
    !file.startsWith(".") &&
    !/[/\\]/.test(file) &&
    !CONTROL.test(file) &&
    !file.includes("..");
  if (!plain) {
    throw new LedgerRefusal(
      `"${JSON.stringify(file).slice(1, -1)}" is not a plain .md file name. Use a name such as T280-decision.md: no path separators, no "..", no leading dot, no control characters.`,
    );
  }
}

function checkNoMarker(field: string, text: string): void {
  if (MARKERS.some((marker) => marker.test(text))) {
    throw new LedgerRefusal(
      `the ${field} contains a context-guard marker ("context_retrieve id=..." or "chars hidden here by a client-side trim"). ` +
        `That is a placeholder for text that was trimmed from your view, not content. Re-read the source file and write the real text.`,
    );
  }
}

export function ledgerUpdate({ cwd, operation, file, heading, body }: LedgerRequest): LedgerResult {
  if (operation !== "create" && operation !== "append") {
    throw new LedgerRefusal(`unknown operation "${String(operation)}". Use "create" or "append"; nothing else writes the ledger.`);
  }
  checkFileName(file);
  if (body.trim() === "") throw new LedgerRefusal("the body is empty or only whitespace.");
  checkNoMarker("body", body);

  const dir = join(cwd, ...LEDGER_DIR);
  const path = join(dir, file);

  if (operation === "create") {
    mkdirSync(dir, { recursive: true });
    try {
      // flag "wx" fails if anything already sits at the path, a symlink included.
      writeFileSync(path, `${body.trimEnd()}\n`, { flag: "wx" });
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST") {
        throw new LedgerRefusal(
          `${file} already exists, and create never overwrites. To add to it, use operation "append" with a heading.`,
        );
      }
      throw error;
    }
  } else {
    // operation is "append" here: the check at the top refused everything else.
    const title = heading ?? "";
    if (title.trim() === "") throw new LedgerRefusal("append needs a non-empty heading.");
    if (/[\r\n]/.test(title)) throw new LedgerRefusal("the heading must be a single line.");
    checkNoMarker("heading", title);

    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      throw new LedgerRefusal(`${file} does not exist in .planning/ledger/. Use operation "create" to make it first.`);
    }
    if (!stat.isFile()) {
      throw new LedgerRefusal(`${file} is not a regular file (a symlink or a directory is refused), so it will not be appended to.`);
    }

    const current = readFileSync(path, "utf8");
    const separator = current === "" || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    appendFileSync(path, `${separator}## ${title.trim()}\n\n${body.trimEnd()}\n`);
  }

  return { file, operation, size: statSync(path).size };
}
