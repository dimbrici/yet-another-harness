// Shared primitives for the `yeah` installer: errors, hashing, tree walking,
// atomic file writes and subprocess calls.
//
// Deviation from plan §4's six-file list: these helpers are used by every module,
// so they live in one file instead of being duplicated four times.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ErrorKind =
  | 'usage'
  | 'fetch'
  | 'prerequisite'
  | 'drift'
  | 'foreign'
  | 'duplicate'
  | 'apply'
  | 'guard'
  | 'internal';

// One exit code per named failure class (plan §4 P4), so a caller can tell the
// classes apart without parsing the message.
export const EXIT_CODES: Record<ErrorKind, number> = {
  usage: 1,
  fetch: 2,
  prerequisite: 3,
  drift: 4,
  foreign: 5,
  duplicate: 6,
  apply: 7,
  guard: 8,
  internal: 9,
};

export class YeahError extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = 'YeahError';
    this.kind = kind;
  }
}

export function exitCodeFor(kind: ErrorKind): number {
  return EXIT_CODES[kind] ?? EXIT_CODES.internal;
}

export function sha256OfBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function sha256OfFile(absPath: string): string {
  return sha256OfBytes(fs.readFileSync(absPath));
}

export function exists(absPath: string): boolean {
  try {
    fs.lstatSync(absPath);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(absPath: string): boolean {
  try {
    return fs.lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export type WalkEntry = {
  rel: string; // posix-style path relative to the walked root
  abs: string;
  kind: 'file' | 'symlink' | 'other';
  exec: boolean;
  size: number;
};

// Sorted, deterministic walk that never follows symlinks. A missing root yields [].
export function walkTree(root: string): WalkEntry[] {
  if (!exists(root)) return [];
  const out: WalkEntry[] = [];
  const visit = (dir: string) => {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const abs = path.join(dir, name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) {
        out.push({ rel, abs, kind: 'symlink', exec: false, size: 0 });
      } else if (st.isDirectory()) {
        visit(abs);
      } else if (st.isFile()) {
        out.push({ rel, abs, kind: 'file', exec: isExecutable(st.mode), size: st.size });
      } else {
        out.push({ rel, abs, kind: 'other', exec: false, size: st.size });
      }
    }
  };
  visit(root);
  return out;
}

export function isExecutable(mode: number): boolean {
  return (mode & 0o111) !== 0;
}

export function ensureDir(absDir: string): void {
  fs.mkdirSync(absDir, { recursive: true });
}

export function removeTree(absPath: string): void {
  if (!exists(absPath)) return;
  fs.rmSync(absPath, { recursive: true, force: true });
}

export function copyTree(from: string, to: string): void {
  const entries = walkTree(from);
  ensureDir(to);
  for (const entry of entries) {
    const dest = path.join(to, entry.rel);
    if (entry.kind === 'file') {
      ensureDir(path.dirname(dest));
      fs.copyFileSync(entry.abs, dest);
      fs.chmodSync(dest, entry.exec ? 0o755 : 0o644);
    }
  }
}

// Write through a sibling temp file plus rename, so a reader never sees a
// half-written file. `mode` is applied before the rename.
export function writeFileAtomic(absPath: string, bytes: Uint8Array | string, mode: number): void {
  ensureDir(path.dirname(absPath));
  const tmp = path.join(
    path.dirname(absPath),
    `.yeah-tmp-${path.basename(absPath)}-${process.pid}-${Date.now()}`,
  );
  fs.writeFileSync(tmp, bytes, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, absPath);
}

export function readTextIfExists(absPath: string): string | null {
  try {
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

export function readJsonIfExists(absPath: string): unknown | null {
  const text = readTextIfExists(absPath);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Containment test on normalized absolute paths. Equality is reported as false so
// callers decide what an exact match means for them.
export function isUnder(childAbs: string, parentAbs: string): boolean {
  const rel = path.relative(path.resolve(parentAbs), path.resolve(childAbs));
  if (rel === '') return false;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export type RunResult = { code: number; stdout: string; stderr: string; command: string };

export type RunOptions = {
  cwd?: string;
  env?: Record<string, string>;
};

// Every subprocess in this tool goes through here: argument array, shell disabled,
// no string interpolation.
export function run(command: string, args: string[], options: RunOptions = {}): RunResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const shown = `${command} ${args.join(' ')}`;
  if (result.error) {
    throw new YeahError('internal', `cannot run ${shown}: ${result.error.message}`);
  }
  return {
    code: result.status === null ? -1 : result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    command: shown,
  };
}

export function runOrThrow(
  kind: ErrorKind,
  what: string,
  command: string,
  args: string[],
  options: RunOptions = {},
): RunResult {
  const result = run(command, args, options);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-3).join(' | ');
    throw new YeahError(kind, `${what} failed (${result.command}): ${detail}`);
  }
  return result;
}

export type SnapshotEntry = { kind: 'file' | 'symlink' | 'other'; sha256: string | null; exec: boolean };

// Content snapshot of a tree, keyed by posix relative path. Used to prove that a
// run wrote nothing (before/after equality) and that a rollback restored a root
// exactly. A missing root snapshots to an empty map, so absence compares equal to
// absence and unequal to any write.
export function snapshotTree(rootAbs: string): Map<string, SnapshotEntry> {
  const out = new Map<string, SnapshotEntry>();
  for (const entry of walkTree(rootAbs)) {
    out.set(entry.rel, {
      kind: entry.kind,
      sha256: entry.kind === 'file' ? sha256OfFile(entry.abs) : null,
      exec: entry.exec,
    });
  }
  return out;
}

export function snapshotDirs(rootAbs: string): string[] {
  if (!exists(rootAbs) || isSymlink(rootAbs) || !fs.statSync(rootAbs).isDirectory()) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const st = fs.lstatSync(abs);
      if (st.isDirectory() && !st.isSymbolicLink()) {
        out.push(path.relative(rootAbs, abs).split(path.sep).join('/'));
        visit(abs);
      }
    }
  };
  visit(rootAbs);
  return out;
}

// Human-readable differences between two snapshots, one line per path.
export function diffSnapshots(
  before: Map<string, SnapshotEntry>,
  after: Map<string, SnapshotEntry>,
): string[] {
  const diffs: string[] = [];
  const rels = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const rel of rels) {
    const a = before.get(rel);
    const b = after.get(rel);
    if (a === undefined) {
      diffs.push(`added ${rel}`);
      continue;
    }
    if (b === undefined) {
      diffs.push(`removed ${rel}`);
      continue;
    }
    if (a.kind !== b.kind) diffs.push(`kind changed ${rel} (${a.kind} -> ${b.kind})`);
    else if (a.sha256 !== b.sha256) diffs.push(`content changed ${rel}`);
    else if (a.exec !== b.exec) diffs.push(`exec bit changed ${rel}`);
  }
  return diffs;
}

export function snapshotsEqual(
  before: Map<string, SnapshotEntry>,
  after: Map<string, SnapshotEntry>,
): boolean {
  return diffSnapshots(before, after).length === 0;
}

// True when this module is the process entry point. `import.meta.main` exists only
// from Node 24.2; older runtimes (the floor is 22) fall back to comparing argv[1].
// Call sites pass `import.meta.main` explicitly: the esbuild bundle replaces that
// literal with `false`, so a bundled module never claims to be the entry point.
export function isEntryPoint(main: boolean | undefined, url: string): boolean {
  if (typeof main === 'boolean') return main;
  const entry = process.argv[1];
  if (entry === undefined || entry === '') return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

export function whichBinary(name: string, env: Record<string, string | undefined>): string | null {
  const pathValue = env.PATH ?? '';
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir === '') continue;
    const candidate = path.join(dir, name);
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && isExecutable(st.mode)) return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}
