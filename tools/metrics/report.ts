#!/usr/bin/env node
// Code metrics report: compares a head run against an optional base run of the
// CRAP (crapper), duplication (dryer) and mutation (mutator) snapshots under
// .metrics/, and renders Markdown for the CI job summary and the sticky PR comment.
// Report only, unless --fail-on-regression is given.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const MARKER = "<!-- code-metrics-report -->";

const USAGE = `usage: report.ts --crap-head FILE --dry-head FILE [--crap-base FILE] [--dry-base FILE]
                 [--mutate-dir DIR] [--crap-threshold N] [--dry-threshold N]
                 [--note TEXT]... [--fail-on-regression] [--summary]
`;

class UsageError extends Error {}

// ---------------------------------------------------------------- EDN reader

const SPACE = /[\s,]*/y;
const KEYWORD_NAME = /[\w./?!-]+/y;
const ATOM = /[^\s,{}[\]():"]+/y;
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const ESCAPES = { '"': '"', "\\": "\\", n: "\n", t: "\t" };

const READERS = {
  "{": readMap,
  "[": (r) => readSeq(r, "]"),
  "(": (r) => readSeq(r, ")"),
  '"': readString,
  ":": readKeyword,
};

export function parseEdn(text) {
  const reader = { text, pos: 0 };
  const value = readValue(reader);
  scan(reader, SPACE);
  if (reader.pos < text.length) fail(reader, "unexpected trailing input");
  return value;
}

function fail(reader, message) {
  throw new Error(`EDN: ${message} at offset ${reader.pos}`);
}

// Match a sticky pattern at the reader position and advance past it.
function scan(reader, pattern) {
  pattern.lastIndex = reader.pos;
  const match = pattern.exec(reader.text);
  if (match === null) return null;
  reader.pos = pattern.lastIndex;
  return match[0];
}

function peek(reader) {
  scan(reader, SPACE);
  return reader.text[reader.pos];
}

function readValue(reader) {
  const ch = peek(reader);
  if (ch === undefined) fail(reader, "unexpected end of input");
  return Object.hasOwn(READERS, ch) ? READERS[ch](reader) : readAtom(reader);
}

function readMap(reader) {
  reader.pos += 1;
  const entries = [];
  while (peek(reader) !== "}") {
    const key = readValue(reader);
    if (typeof key !== "string") fail(reader, "map key must be a keyword or string");
    entries.push([key, readValue(reader)]);
  }
  reader.pos += 1;
  return Object.fromEntries(entries);
}

function readSeq(reader, close) {
  reader.pos += 1;
  const items = [];
  while (peek(reader) !== close) items.push(readValue(reader));
  reader.pos += 1;
  return items;
}

function readString(reader) {
  reader.pos += 1;
  let out = "";
  for (;;) {
    const ch = reader.text[reader.pos];
    if (ch === undefined) fail(reader, "unterminated string");
    reader.pos += 1;
    if (ch === '"') return out;
    out += ch === "\\" ? readEscape(reader) : ch;
  }
}

function readEscape(reader) {
  const code = reader.text[reader.pos];
  reader.pos += 1;
  if (!Object.hasOwn(ESCAPES, code)) fail(reader, "unknown string escape");
  return ESCAPES[code];
}

function readKeyword(reader) {
  reader.pos += 1;
  const name = scan(reader, KEYWORD_NAME);
  if (name === null) fail(reader, "empty keyword");
  return name;
}

function readAtom(reader) {
  const token = scan(reader, ATOM);
  if (token === null) fail(reader, "unexpected character");
  if (token === "nil") return null;
  if (token === "true") return true;
  if (token === "false") return false;
  if (NUMBER.test(token)) return Number(token);
  return fail(reader, `unknown token ${token}`);
}

// ---------------------------------------------------------------- CRAP

// A base that was not measured is null, and has nothing in it.
const listOf = (snapshot, field) => (snapshot === null ? [] : snapshot[field]);
const crapKey = (entry) => JSON.stringify([entry.namespace, entry.name]);
const scoredEntries = (snapshot) =>
  listOf(snapshot, "entries").filter((entry) => typeof entry.crap === "number");
const scoredByKey = (snapshot) => new Map(scoredEntries(snapshot).map((e) => [crapKey(e), e]));
const crapItem = (entry, before, after) => ({
  namespace: entry.namespace,
  name: entry.name,
  before,
  after,
});

const byScoreDesc = (a, b) => b.crap - a.crap;
const crapOf = (byKey, entry) => (byKey.has(crapKey(entry)) ? byKey.get(crapKey(entry)).crap : null);
const gotWorse = (before, after) => before === null || after > before;
const notAbove = (score, threshold) => score === null || score <= threshold;

export function compareCrap(base, head, { threshold, worst = 5 }) {
  const baseEntries = scoredEntries(base);
  const headEntries = [...scoredEntries(head)].sort(byScoreDesc);
  const baseByKey = scoredByKey(base);
  const headByKey = scoredByKey(head);
  const above = (entries) => entries.filter((entry) => entry.crap > threshold);
  const withBefore = (entry) => crapItem(entry, crapOf(baseByKey, entry), entry.crap);
  const withAfter = (entry) => crapItem(entry, entry.crap, crapOf(headByKey, entry));
  return {
    regressions: above(headEntries)
      .map(withBefore)
      .filter((item) => gotWorse(item.before, item.after)),
    fixed: above(baseEntries)
      .map(withAfter)
      .filter((item) => notAbove(item.after, threshold)),
    aboveBefore: base ? above(baseEntries).length : null,
    aboveAfter: above(headEntries).length,
    worst: headEntries.slice(0, worst).map(withBefore),
  };
}

// ---------------------------------------------------------------- duplication

const sideKey = (side, nodes) => `${side.file}\u0000${nodes}`;

// Line numbers are left out on purpose: a pair whose lines moved is still the same pair.
function pairKey(pair) {
  const sides = [sideKey(pair.left, pair["left-nodes"]), sideKey(pair.right, pair["right-nodes"])];
  return JSON.stringify([pair.language, sides.sort()]);
}

const pairsAtOrAbove = (snapshot, threshold) =>
  listOf(snapshot, "candidates").filter((pair) => pair.score >= threshold);

export function compareDry(base, head, { threshold }) {
  const basePairs = pairsAtOrAbove(base, threshold);
  const headPairs = pairsAtOrAbove(head, threshold);
  const baseKeys = new Set(basePairs.map(pairKey));
  const headKeys = new Set(headPairs.map(pairKey));
  return {
    added: headPairs.filter((pair) => !baseKeys.has(pairKey(pair))),
    removed: basePairs.filter((pair) => !headKeys.has(pairKey(pair))),
    countBefore: base ? basePairs.length : null,
    countAfter: headPairs.length,
  };
}

// ---------------------------------------------------------------- mutation

export function lineOf(text, byteOffset) {
  const prefix = Buffer.from(text, "utf8").subarray(0, byteOffset);
  return prefix.filter((byte) => byte === 10).length + 1;
}

const formName = (id) => id.replace(/^defn-?\//, "");
const sumField = (forms, field) => forms.reduce((total, form) => total + form[field], 0);

function lineFor(readSource, file, startByte) {
  const text = readSource(file);
  return typeof text === "string" ? lineOf(text, startByte) : null;
}

function survivorFrom([file, , formId, startByte, , original, mutant], readSource) {
  return {
    file,
    form: formName(formId),
    original,
    mutant,
    line: lineFor(readSource, file, startByte),
  };
}

function survivorsOf(snapshot, readSource) {
  return Object.entries(snapshot.outcomes)
    .filter(([, value]) => value === "survived")
    .map(([key]) => survivorFrom(JSON.parse(key), readSource));
}

export function summarizeMutation(snapshots, { readSource = () => null } = {}) {
  const forms = snapshots.flatMap((snapshot) => snapshot.forms);
  return {
    killed: sumField(forms, "killed"),
    survived: sumField(forms, "survived"),
    uncovered: sumField(forms, "uncovered"),
    survivors: snapshots.flatMap((snapshot) => survivorsOf(snapshot, readSource)),
    uncoveredForms: forms
      .filter((form) => form.uncovered > 0)
      .map((form) => ({ file: form.file, form: formName(form.id), uncovered: form.uncovered })),
  };
}

// ---------------------------------------------------------------- rendering

const code = (text) => (text === "" ? "(empty)" : `\`${text}\``);
const orNone = (lines) => (lines.length > 0 ? lines : ["None."]);
const score = (value) => String(Math.round(value * 10) / 10);
const change = (before, after) => `${before === null ? "new" : score(before)} → ${after === null ? "gone" : score(after)}`;
const countChange = (before, after) => (before === null ? `${after}` : `${before} → ${after}`);

const crapLine = (r) => `- ${code(r.name)} in ${code(r.namespace)}: ${change(r.before, r.after)}`;
const headLine = (r) => `- ${code(r.name)} in ${code(r.namespace)}: ${score(r.after)}`;

const location = (side) => `${side.file}:${side["start-line"]}-${side["end-line"]}`;
const pairLine = (p) =>
  `- ${code(location(p.left))} ↔ ${code(location(p.right))} score ${p.score} (${p.language})`;
const survivorLine = (s) => {
  const where = s.line === null ? s.file : `${s.file}:${s.line}`;
  return `- ${code(where)} ${code(s.form)} ${code(s.original)} → ${code(s.mutant)}`;
};
const uncoveredLine = (f) => `- ${code(f.file)} ${code(f.form)}: ${f.uncovered} uncovered`;

function section(title, summary, groups) {
  const groupLines = ([label, lines]) => ["", `**${label}**`, ...orNone(lines)];
  return [`### ${title}`, "", summary, ...groups.flatMap(groupLines)];
}

// A section that compares head with base. Without a base nothing is known to be new
// or gone, so the head's own list stands alone.
function comparedSection({ title, count, before, after, headOnly, changes }) {
  const groups = before === null ? [headOnly] : changes;
  return section(title, `${count}: ${countChange(before, after)}`, groups);
}

function mutationSection(mutation) {
  if (mutation === null) return ["### Mutation", "", "Mutation testing was not run."];
  const { killed, survived, uncovered } = mutation;
  return section("Mutation", `Killed ${killed}, survived ${survived}, uncovered ${uncovered}.`, [
    ["Survivors", mutation.survivors.map(survivorLine)],
    ["Uncovered", mutation.uncoveredForms.map(uncoveredLine)],
  ]);
}

function notesSection(notes) {
  return notes.length === 0 ? [] : ["", "### Notes", ...notes.map((note) => `- ${note}`)];
}

export function renderReport({ crap, dry, mutation, thresholds, notes = [] }) {
  const lines = [
    MARKER,
    "## Code metrics",
    "",
    "Report only: this check does not fail yet.",
    "",
    ...comparedSection({
      title: "CRAP",
      count: `Functions above ${thresholds.crap}`,
      before: crap.aboveBefore,
      after: crap.aboveAfter,
      headOnly: ["Above the threshold", crap.regressions.map(headLine)],
      changes: [
        ["Regressions", crap.regressions.map(crapLine)],
        ["Fixed", crap.fixed.map(crapLine)],
      ],
    }),
    "",
    ...comparedSection({
      title: "Duplication",
      count: `Pairs at or above ${thresholds.dry}`,
      before: dry.countBefore,
      after: dry.countAfter,
      headOnly: ["At or above the threshold", dry.added.map(pairLine)],
      changes: [
        ["New", dry.added.map(pairLine)],
        ["Gone", dry.removed.map(pairLine)],
      ],
    }),
    "",
    ...mutationSection(mutation),
    ...notesSection(notes),
  ];
  return `${lines.join("\n")}\n`;
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

const newCount = (before, count) => (before === null ? "" : `, ${count}`);

export function renderSummary({ crap, dry, thresholds }) {
  const functions = plural(crap.aboveAfter, "function", "functions");
  const pairs = plural(dry.countAfter, "duplicate pair", "duplicate pairs");
  const worse = newCount(crap.aboveBefore, `${crap.regressions.length} new or worse`);
  const added = newCount(dry.countBefore, `${dry.added.length} new`);
  return (
    `metrics (report only): ${functions} above CRAP ${thresholds.crap}${worse}; ` +
    `${pairs} at or above ${thresholds.dry}${added}\n`
  );
}

export function hasRegressions({ crap, dry, mutation }) {
  return (
    crap.regressions.length > 0 ||
    dry.added.length > 0 ||
    (mutation !== null && (mutation.survived > 0 || mutation.uncovered > 0))
  );
}

// ---------------------------------------------------------------- command line

const DEFAULTS = { crapThreshold: "10", dryThreshold: "0.8" };
const VALUE_FLAGS = {
  "--crap-head": "crapHead",
  "--dry-head": "dryHead",
  "--crap-base": "crapBase",
  "--dry-base": "dryBase",
  "--mutate-dir": "mutateDir",
  "--crap-threshold": "crapThreshold",
  "--dry-threshold": "dryThreshold",
};

const SWITCHES = { "--fail-on-regression": "failOnRegression", "--summary": "summary" };
const isValueFlag = (flag) => flag === "--note" || Object.hasOwn(VALUE_FLAGS, flag);

function assignValue(args, flag, value) {
  if (flag === "--note") args.notes.push(value);
  else args[VALUE_FLAGS[flag]] = value;
}

function parseArgs(argv) {
  const args = { ...DEFAULTS, notes: [], failOnRegression: false, summary: false };
  let i = 0;
  while (i < argv.length) {
    const flag = argv[i];
    if (Object.hasOwn(SWITCHES, flag)) {
      args[SWITCHES[flag]] = true;
      i += 1;
      continue;
    }
    if (!isValueFlag(flag)) throw new UsageError(`unknown argument ${flag}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    assignValue(args, flag, value);
    i += 2;
  }
  return args;
}

function numberFlag(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new UsageError(`${name} needs a number`);
  return number;
}

function readEdnFile(path) {
  return parseEdn(readFileSync(path, "utf8"));
}

function readRequired(path, flag) {
  if (path === undefined) throw new UsageError(`${flag} is required`);
  try {
    return readEdnFile(path);
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${error.message}`);
  }
}

function readOptional(path, label, notes) {
  if (path === undefined) return null;
  try {
    return readEdnFile(path);
  } catch {
    notes.push(`${label} could not be read, so it is compared as no base.`);
    return null;
  }
}

function readMutation(dir, notes) {
  if (dir === undefined) return null;
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".edn"))
      .sort()
      .map((name) => readEdnFile(join(dir, name)));
  } catch {
    notes.push(`Mutation snapshots in ${dir} could not be read, so mutation was not run.`);
    return null;
  }
}

function loadInputs(args, notes) {
  return {
    crapHead: readRequired(args.crapHead, "--crap-head"),
    dryHead: readRequired(args.dryHead, "--dry-head"),
    crapBase: readOptional(args.crapBase, "CRAP base", notes),
    dryBase: readOptional(args.dryBase, "Duplication base", notes),
    mutation: readMutation(args.mutateDir, notes),
  };
}

function readSource(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function report(argv) {
  const args = parseArgs(argv);
  const thresholds = {
    crap: numberFlag(args.crapThreshold, "--crap-threshold"),
    dry: numberFlag(args.dryThreshold, "--dry-threshold"),
  };
  const notes = [...args.notes];
  const inputs = loadInputs(args, notes);
  const crap = compareCrap(inputs.crapBase, inputs.crapHead, { threshold: thresholds.crap });
  const dry = compareDry(inputs.dryBase, inputs.dryHead, { threshold: thresholds.dry });
  const mutation = inputs.mutation ? summarizeMutation(inputs.mutation, { readSource }) : null;
  const render = args.summary ? renderSummary : renderReport;
  process.stdout.write(render({ crap, dry, mutation, thresholds, notes }));
  return args.failOnRegression && hasRegressions({ crap, dry, mutation }) ? 1 : 0;
}

function runCli(argv) {
  try {
    return report(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`report.ts: ${error.message}\n${USAGE}`);
    return 2;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
