// Repo mode: `yeah init`, repo-mode `yeah check`, and `yeah diff`.
//
// All three verbs work on one consumer repository (`--project`) and read the
// framework payload from a local checkout at a git ref (`--framework` + `--ref`).
// The payload therefore comes from git objects, not from a dirty working tree,
// which is what makes `init` offline and deterministic (R4). No network, no
// machine home, no extensions root (R4, R8).
//
// Wire order for every verb: prerequisites (exit 3), then the complete plan on
// stdout, then — init only — stop conditions (exit 5, exit 6), then the writes,
// then drift (exit 4). Nothing is written before its plan line was printed, and
// `--dry-run` performs exactly the plan with zero writes (rule amendment:
// "no unprinted fallback"). Init and diff may print one `note:` line right after
// their header, before the plan, when an installed copy resolves a symbolic
// --ref; it is output only and changes no exit code or write.
//
// Machine-home `yeah install` is untouched: `apply.ts` `replaceRoot` keeps its
// exclusive job and this module never calls it.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  assertWritable,
  collectRepoPayload,
  findProtectedViolation,
  loadOwnedTable,
  projectProtectedRoots,
  type RepoFile,
} from './map.ts';
import {
  buildInitRecord,
  initRecordPath,
  INIT_RECORD_REL,
  readInitRecord,
  type InitRecord,
  writeInitRecord,
} from './record.ts';
import { declaredRoles, routingDriftLines } from './routing.ts';
import { shortShaOf } from './source.ts';
import {
  EXIT_CODES,
  YeahError,
  copyTree,
  ensureDir,
  exists,
  isSymlink,
  readJsonIfExists,
  readTextIfExists,
  removeTree,
  run,
  runOrThrow,
  sha256OfFile,
  walkTree,
  writeFileAtomic,
} from './util.ts';

export const NODE_FLOOR = 22;

const ORCH_REL = '.planning/orch';
const ROUTING_REL = '.planning/orch/agents/orchestrator-routing.yaml';
const PROJECT_SKILLS_REL = '.agents/skills';
const FRAMEWORK_ROUTING_SOURCE = 'framework/agents/orchestrator-routing.yaml';

export type Sink = (line: string) => void;

export type RepoContext = {
  project: string;
  frameworkRepo: string;
  ref: string;
  dryRun: boolean;
  overwrite: boolean;
  now: () => Date;
  sink: Sink;
};

export type RepoRun = { exitCode: number; wrote: number; retired: number };

// ------------------------------------------------------------------ primitives

// Repo mode refuses four classes by name and treats every other failure as an
// internal one, so a caller can branch on the code without parsing text.
export function repoExitCode(error: unknown): number {
  if (error instanceof YeahError) {
    if (
      error.kind === 'prerequisite' ||
      error.kind === 'drift' ||
      error.kind === 'foreign' ||
      error.kind === 'duplicate' ||
      error.kind === 'guard'
    ) {
      return EXIT_CODES[error.kind];
    }
  }
  return EXIT_CODES.internal;
}

function absInProject(project: string, destRel: string): string {
  return path.join(project, ...destRel.split('/'));
}

export function checkNodeFloor(version: string, sink: Sink): void {
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  if (Number.isNaN(major) || major < NODE_FLOOR) {
    throw new YeahError(
      'prerequisite',
      `yeah needs node >= ${NODE_FLOOR}; this runtime is node ${version} — upgrade node to ${NODE_FLOOR} or newer`,
    );
  }
  sink(`prerequisite node: ${version} >= ${NODE_FLOOR}`);
}

export function checkGitAvailable(): void {
  const probe = run('git', ['--version']);
  if (probe.code !== 0) {
    throw new YeahError('prerequisite', 'git is required for repo mode and was not found on PATH');
  }
}

// Repo mode reaches a git checkout through git and an installed bundle without it,
// so the prerequisite belongs to the root rather than to the verb: an installed root
// names its one commit in a marker and needs no git binary at all.
function requireGitUnlessInstalled(frameworkRepo: string): void {
  if (installedFrameworkSha(frameworkRepo) === null) checkGitAvailable();
}

function assertProject(project: string): void {
  if (!exists(project) || !fs.statSync(project).isDirectory()) {
    throw new YeahError('prerequisite', `not a consumer repository: ${project} is not a directory`);
  }
}

// --------------------------------------------------------------------- payload

export type RepoEntry = {
  destRel: string; // repo-relative destination, posix separators
  sourceAbs: string; // file to read the bytes from
  sha256: string;
  mode: number; // 0o755 or 0o644, as the table declares
};

export type RepoPayload = {
  sha: string; // the commit the payload was read from
  shortSha: string;
  treeDir: string | null; // scratch extraction to remove, or null
  entries: RepoEntry[];
  seed: RepoEntry | null;
  frameworkRouting: string | null; // the framework's own routing text, for R7
};

// The destination set is the machine-home table's, re-based onto the project
// (R10). The extensions root is machine-home-only, so repo mode drops it (R8).
function destinationOf(file: RepoFile): string | null {
  const table = loadOwnedTable();
  const root = table.roots.find((candidate) => candidate.id === file.rootId);
  if (file.rootId === null) {
    const owned = table.files.find((candidate) => candidate.source === file.sourcePath);
    if (owned !== undefined) return owned.destRel;
    const seed = table.seeds.find((candidate) => candidate.source === file.sourcePath);
    if (seed !== undefined) return seed.destRel;
    throw new YeahError('internal', `payload path ${file.sourcePath} has no owned destination`);
  }
  if (root === undefined) {
    throw new YeahError('internal', `payload path ${file.sourcePath} names unknown root ${file.rootId}`);
  }
  if (root.base === 'home') return null;
  return `${root.destRel}/${file.relInRoot}`;
}

// Materialises a ref's framework tree in a scratch directory and maps it onto the
// project's destinations. The extraction is read-only for the project and removed
// by the caller, so no verb leaves scratch state behind.
export function payloadAtRef(frameworkRepo: string, ref: string): RepoPayload {
  return payloadOf(frameworkRepo, resolveInRepo(frameworkRepo, ref, `ref ${ref}`));
}

// An installed copy holds one commit, so any symbolic ref (`--ref v2`) silently
// resolves to it. Say so once, on the run that does it. Null when the note would be
// noise: a git checkout, a concrete sha, or a default/latest spelling (`main`, `HEAD`).
function installedRefNote(frameworkRepo: string, ref: string, shortSha: string): string | null {
  if (installedFrameworkSha(frameworkRepo) === null) return null;
  if (/^[0-9a-f]{7,40}$/i.test(ref) || ref === 'main' || ref === 'HEAD') return null;
  return `note: ${frameworkRepo} is an installed copy of ${shortSha}; --ref ${ref} resolves to that commit (install a newer @dimbrici/yeah, or pass --framework <checkout>, to use another ref)`;
}

// The payload at the commit a record names, for `check` and `diff`.
function payloadAtCommit(frameworkRepo: string, sha: string): RepoPayload {
  return payloadOf(frameworkRepo, resolveInRepo(frameworkRepo, sha, `the recorded commit ${sha}`));
}

// An installed framework root (an installed @dimbrici/yeah release tarball) carries this
// file instead of git history; `prepack` writes it with the commit the package was
// built from (tools/yeah/write-marker.ts), and it is read back here rather than
// resolved through git.
export const INSTALLED_FRAMEWORK_MARKER = '.yeah-framework.json';

export function readInstalledShortSha(pkgRoot: string): string | null {
  const marker = readJsonIfExists(path.join(pkgRoot, INSTALLED_FRAMEWORK_MARKER));
  const value = (marker as { shortSha?: unknown } | null)?.shortSha;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// The commit an installed (non-git) framework root was cut from, or null when
// the directory is a git checkout and must be resolved through git instead.
function installedFrameworkSha(frameworkRepo: string): string | null {
  // An install root carries the marker; `--framework` points at its `framework/`
  // subdirectory, so the parent is checked too for older layouts.
  const candidates = [frameworkRepo, path.dirname(frameworkRepo)];
  const markerAbs = candidates
    .map((dir) => path.join(dir, INSTALLED_FRAMEWORK_MARKER))
    .find((abs) => exists(abs));
  if (markerAbs === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(markerAbs, 'utf8'));
  } catch (error) {
    throw new YeahError(
      'prerequisite',
      `framework root ${frameworkRepo} has an unreadable ${INSTALLED_FRAMEWORK_MARKER}: ${(error as Error).message}`,
    );
  }
  const sha = (parsed as { sha?: unknown } | null)?.sha;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new YeahError(
      'prerequisite',
      `framework root ${frameworkRepo} has an invalid ${INSTALLED_FRAMEWORK_MARKER}: expected {"sha":"<40 hex>"}`,
    );
  }
  return sha;
}

// A commit this checkout must hold. Read back rather than trusted: a record naming
// a commit the checkout no longer has is a prerequisite failure, not drift.
function resolveInRepo(frameworkRepo: string, rev: string, what: string): string {
  if (!exists(frameworkRepo) || !fs.statSync(frameworkRepo).isDirectory()) {
    throw new YeahError('prerequisite', `framework checkout ${frameworkRepo} is not a directory`);
  }
  // An installed release root is not a git checkout. It carries exactly one
  // commit, named in its marker, and every ref resolves to that commit.
  const installed = installedFrameworkSha(frameworkRepo);
  if (installed !== null) {
    const wanted = rev.replace(/\^\{commit\}$/, '');
    if (wanted === installed || wanted === shortShaOf(installed)) return installed;
    // An installed root holds exactly one commit, so a symbolic ref (`main`,
    // `HEAD`) names that commit too. Only a *different* concrete sha is a miss.
    const looksLikeSha = /^[0-9a-f]{7,40}$/i.test(wanted);
    if (!looksLikeSha) return installed;
    throw new YeahError(
      'prerequisite',
      `framework root ${frameworkRepo} is an installed copy of ${shortShaOf(installed)} and does not resolve ${what}`,
    );
  }
  const resolve = run('git', ['-C', frameworkRepo, 'rev-parse', '--verify', `${rev}^{commit}`]);
  if (resolve.code !== 0) {
    throw new YeahError(
      'prerequisite',
      `framework checkout ${frameworkRepo} does not resolve ${what}: ${(resolve.stderr || resolve.stdout).trim()}`,
    );
  }
  return resolve.stdout.trim();
}

function payloadOf(frameworkRepo: string, sha: string): RepoPayload {
  const treeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yeah-repo-payload-'));
  try {
    const tree = path.join(treeDir, 'tree');
    ensureDir(tree);
    if (installedFrameworkSha(frameworkRepo) !== null) {
      // Already a plain directory: copy it, so nothing downstream has to care
      // that the tree did not come out of git. The marker is dropped so the
      // copied tree holds only payload content, as a git export would.
      copyTree(frameworkRepo, tree);
      removeTree(path.join(tree, INSTALLED_FRAMEWORK_MARKER));
    } else {
      const archive = path.join(treeDir, 'payload.tar');
      runOrThrow(
        'prerequisite',
        'framework archive',
        'git',
        ['-C', frameworkRepo, 'archive', '--format=tar', `--output=${archive}`, sha],
      );
      runOrThrow('prerequisite', 'framework extract', 'tar', ['-xf', archive, '-C', tree]);
      removeTree(archive);
    }

    const entries: RepoEntry[] = [];
    let seed: RepoEntry | null = null;
    const seedSource = loadOwnedTable().seeds[0]?.source ?? null;
    for (const file of collectRepoPayload(tree)) {
      const destRel = destinationOf(file);
      if (destRel === null) continue;
      const entry: RepoEntry = {
        destRel,
        sourceAbs: path.join(tree, ...file.sourcePath.split('/')),
        sha256: file.sha256,
        mode: file.mode,
      };
      if (file.sourcePath === seedSource) seed = entry;
      else entries.push(entry);
    }
    entries.sort((a, b) => a.destRel.localeCompare(b.destRel));

    const routingSource = seed?.sourceAbs ?? path.join(tree, ...FRAMEWORK_ROUTING_SOURCE.split('/'));
    return {
      sha,
      shortSha: shortShaOf(sha),
      treeDir,
      entries,
      seed,
      frameworkRouting: readTextIfExists(routingSource),
    };
  } catch (error) {
    removeTree(treeDir);
    throw error;
  }
}

// ----------------------------------------------------------------------- guard

// R10/guard: no repo-mode write may resolve under a space-owned record directory.
function assertRepoWritable(project: string, destRel: string): void {
  assertWritable(absInProject(project, destRel), projectProtectedRoots(project));
}

// `check` never writes, so it refuses to *touch* rather than to write.
function assertRepoTouchable(project: string, destRel: string): void {
  const violation = findProtectedViolation(absInProject(project, destRel), projectProtectedRoots(project));
  if (violation !== null) {
    throw new YeahError(
      'guard',
      `${destRel} resolves under protected path ${violation}; repo mode never reads or writes it`,
    );
  }
}

// R8: repo mode never writes an extensions root, on either side of Gate 1.
function assertNotExtensions(destRel: string): void {
  if (destRel === '.pi' || destRel.startsWith('.pi/')) {
    throw new YeahError('guard', `refusing to write ${destRel}: repo mode never writes an extensions root`);
  }
}

// ------------------------------------------------------------------ inspection

function contentOf(abs: string): string | null {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function skillNameOf(skillMdAbs: string, fallback: string): string {
  const text = contentOf(skillMdAbs) ?? '';
  const match = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(text);
  if (match !== null) {
    for (const line of match[1].split(/\r?\n/)) {
      const nameMatch = /^name:\s*(.+?)\s*$/.exec(line);
      if (nameMatch !== null) return nameMatch[1].replace(/^['"]|['"]$/g, '');
    }
  }
  return fallback;
}

// The skill-name scan R6 asks for: what Pi would discover in `<project>/.agents/skills/`,
// compared against the skill names the payload installs into `.planning/orch/skills/`.
export function duplicateSkillNames(
  project: string,
  entries: RepoEntry[],
): Array<{ name: string; projectPath: string; frameworkPath: string }> {
  const skillsRoot = absInProject(project, PROJECT_SKILLS_REL);
  const projectNames = new Map<string, string>();
  for (const walked of walkTree(skillsRoot)) {
    if (walked.kind !== 'file' || path.posix.basename(walked.rel) !== 'SKILL.md') continue;
    const dir = walked.rel.split('/')[0] ?? '';
    if (dir === '' || walked.rel !== `${dir}/SKILL.md`) continue;
    const name = skillNameOf(walked.abs, dir);
    if (!projectNames.has(name)) projectNames.set(name, walked.abs);
  }

  const frameworkNames = new Map<string, string>();
  const prefix = '.planning/orch/skills/';
  for (const entry of entries) {
    if (!entry.destRel.startsWith(prefix)) continue;
    const rest = entry.destRel.slice(prefix.length);
    const dir = rest.split('/')[0] ?? '';
    if (dir === '' || rest !== `${dir}/SKILL.md`) continue;
    const name = skillNameOf(entry.sourceAbs, dir);
    if (!frameworkNames.has(name)) frameworkNames.set(name, entry.sourceAbs);
  }

  const found: Array<{ name: string; projectPath: string; frameworkPath: string }> = [];
  for (const [name, projectPath] of [...projectNames].sort(([a], [b]) => a.localeCompare(b))) {
    const frameworkPath = frameworkNames.get(name);
    if (frameworkPath !== undefined) found.push({ name, projectPath, frameworkPath });
  }
  return found;
}

function hasSameContent(abs: string, entry: RepoEntry): boolean {
  if (!exists(abs) || isSymlink(abs)) return false;
  const stat = fs.lstatSync(abs);
  if (!stat.isFile()) return false;
  if (sha256OfFile(abs) !== entry.sha256) return false;
  return (stat.mode & 0o111) !== 0 === (entry.mode === 0o755);
}

// ------------------------------------------------------------- installed content

// The check identity is the recorded commit: `check` compares the local files
// against the framework tree at that commit (R4), so a record never has to carry
// a content digest of its own. Missing files are named; the rest is one verdict.
function installedDrift(project: string, record: InitRecord): string[] {
  const lines: string[] = [];
  for (const destRel of record.installedPaths) {
    const abs = absInProject(project, destRel);
    if (!exists(abs) || isSymlink(abs) || !fs.lstatSync(abs).isFile()) {
      lines.push(`missing: ${destRel}`);
    }
  }
  return lines;
}

// ------------------------------------------------------------------------- plan

export type InitPlan = {
  entries: RepoEntry[];
  writes: RepoEntry[];
  unchanged: RepoEntry[];
  claims: string[];
  collisions: string[];
  extras: string[];
  retirements: string[];
  seed: RepoEntry | null;
  seedWrite: boolean;
  seedPresent: boolean;
  duplicates: Array<{ name: string; projectPath: string; frameworkPath: string }>;
  drift: string[];
  sha: string;
  record: InitRecord | null;
  // R3: no usable record — a missing one, or a present one that cannot be read.
  // Either way the run prints the claim list and continues; it never prompts.
  recordState: 'absent' | 'corrupt' | 'valid';
  recordDetail: string | null;
  migrating: boolean;
  onDiskSchemaVersion: number | null;
};

function planInit(context: RepoContext, payload: RepoPayload): InitPlan {
  const { project } = context;
  const state = readInitRecord(project);
  const record = state.exists && !state.corrupt ? state.record : null;
  const recorded = new Set(record?.installedPaths ?? []);

  const writes: RepoEntry[] = [];
  const unchanged: RepoEntry[] = [];
  const claims: string[] = [];
  const collisions: string[] = [];

  // Guard before the plan is printed or anything is written: a table violation is
  // a stop (exit 8), never a partial run (R10, A14).
  for (const destRel of recorded) assertRepoWritable(project, destRel);
  assertRepoWritable(project, INIT_RECORD_REL);

  for (const entry of payload.entries) {
    assertRepoWritable(project, entry.destRel);
    assertNotExtensions(entry.destRel);
    const abs = absInProject(project, entry.destRel);
    if (!exists(abs)) {
      writes.push(entry);
      continue;
    }
    if (isSymlink(abs)) {
      throw new YeahError('guard', `refusing to write ${entry.destRel}: it is a symlink`);
    }
    if (hasSameContent(abs, entry)) {
      unchanged.push(entry);
      continue;
    }
    if (record === null) claims.push(entry.destRel);
    else if (!recorded.has(entry.destRel)) collisions.push(entry.destRel);
    writes.push(entry);
  }

  const payloadRels = new Set(payload.entries.map((entry) => entry.destRel));
  const seedRel = payload.seed === null ? null : payload.seed.destRel;
  // R7: the routing file is space-owned and seed-only, so it is never tracked in
  // `installedPaths` and never retired — it only ever gets created once.
  const retirements = [...recorded].filter((rel) => !payloadRels.has(rel) && rel !== seedRel).sort();

  // R5: repo-authored files under the declared subpaths that this tool does not
  // own are kept and never overwritten, so they are reported rather than touched.
  const extras: string[] = [];
  for (const root of loadOwnedTable().roots) {
    if (root.base === 'home') continue;
    for (const walked of walkTree(absInProject(project, root.destRel))) {
      if (walked.kind !== 'file') continue;
      const destRel = `${root.destRel}/${walked.rel}`;
      if (payloadRels.has(destRel) || recorded.has(destRel) || destRel === seedRel) continue;
      extras.push(destRel);
    }
  }

  const routingAbs = absInProject(project, ROUTING_REL);
  const seedAbs = payload.seed === null ? null : absInProject(project, payload.seed.destRel);
  const seedPresent = seedAbs !== null && exists(seedAbs) && !isSymlink(seedAbs);
  const seedText = seedPresent ? readTextIfExists(routingAbs) : payload.frameworkRouting;

  return {
    entries: payload.entries,
    writes,
    unchanged,
    claims,
    collisions,
    extras: extras.sort(),
    retirements,
    seed: payload.seed,
    // R7: created once, never overwritten — not even under --overwrite.
    seedWrite: payload.seed !== null && !seedPresent,
    seedPresent,
    duplicates: duplicateSkillNames(project, payload.entries),
    // R7: the seed is seed-only, so the document judged here is the one that will
    // be on disk after this run: the framework's own text when the seed is being
    // created, and the space-owned file when it already exists.
    drift: routingDriftLines(routingAbs, seedText, declaredRoles(payload.frameworkRouting)),
    sha: payload.sha,
    record,
    recordState: !state.exists ? 'absent' : state.corrupt ? 'corrupt' : 'valid',
    recordDetail: state.detail,
    migrating: state.exists && !state.corrupt && state.needsMigration,
    onDiskSchemaVersion: state.onDiskSchemaVersion,
  };
}

function planLines(context: RepoContext, plan: InitPlan): string[] {
  const lines: string[] = [];
  const writeSet = new Set(plan.writes.map((entry) => entry.destRel));
  for (const entry of plan.entries) {
    const verb = writeSet.has(entry.destRel) ? 'write' : 'unchanged';
    lines.push(`${verb}: ${entry.destRel}${entry.mode === 0o755 ? ' (0755)' : ''}`);
  }
  if (plan.recordState === 'corrupt') {
    lines.push(`claim (unreadable record): ${initRecordPath(context.project)} — ${plan.recordDetail}`);
  }
  for (const rel of plan.retirements) lines.push(`retire: ${rel}`);
  for (const rel of plan.claims) lines.push(`claim (no record): ${rel}`);
  for (const rel of plan.collisions) lines.push(`collision (unrecorded): ${rel}`);
  for (const rel of plan.extras) lines.push(`keep (repo-authored, untracked): ${rel}`);
  if (plan.seed === null) {
    lines.push('seed routing: the payload declares no routing seed');
  } else if (plan.seedPresent) {
    lines.push(`seed routing: kept, never overwritten: ${plan.seed.destRel}`);
  } else {
    lines.push(`seed routing: create (seed-only): ${plan.seed.destRel}`);
  }
  for (const duplicate of plan.duplicates) {
    lines.push(
      `duplicate skill name ${duplicate.name}: ${duplicate.projectPath} and ${duplicate.frameworkPath} would both load`,
    );
  }
  for (const line of plan.drift) lines.push(line);
  lines.push(
    `plan: ${plan.writes.length} write, ${plan.retirements.length} retire, ${plan.claims.length} claim, ${plan.collisions.length} collision, ${plan.extras.length} kept, routing ${plan.drift.length === 0 ? 'ok' : 'drift'}`,
  );
  if (context.dryRun) lines.push('dry-run: wrote nothing');
  return lines;
}

// ------------------------------------------------------------------------- init

function writeEntry(project: string, entry: RepoEntry): void {
  assertRepoWritable(project, entry.destRel);
  assertNotExtensions(entry.destRel);
  const destAbs = absInProject(project, entry.destRel);
  ensureDir(path.dirname(destAbs));
  writeFileAtomic(destAbs, fs.readFileSync(entry.sourceAbs), entry.mode);
}

// Removes a retired file, then any directory the removal left empty, stopping at
// `.planning/orch/` so a shared parent is never taken away.
function retireEntry(project: string, destRel: string): void {
  assertRepoWritable(project, destRel);
  assertNotExtensions(destRel);
  const destAbs = absInProject(project, destRel);
  if (isSymlink(destAbs)) {
    throw new YeahError('guard', `refusing to retire ${destRel}: it is a symlink`);
  }
  removeTree(destAbs);
  const stop = absInProject(project, ORCH_REL);
  let dir = path.dirname(destAbs);
  while (dir !== stop && dir.startsWith(stop)) {
    const remaining = fs.readdirSync(dir);
    if (remaining.length > 0) break;
    fs.rmdirSync(dir);
    dir = path.dirname(dir);
  }
}

export function runInit(context: RepoContext): RepoRun {
  const { project, sink } = context;
  checkNodeFloor(process.versions.node, sink);
  requireGitUnlessInstalled(context.frameworkRepo);
  assertProject(project);

  const payload = payloadAtRef(context.frameworkRepo, context.ref);
  try {
    const plan = planInit(context, payload);
    sink(
      `yeah init project=${project} framework=${context.frameworkRepo} ref=${context.ref} sha=${payload.shortSha}`,
    );
    const refNote = installedRefNote(context.frameworkRepo, context.ref, payload.shortSha);
    if (refNote !== null) sink(refNote);
    for (const line of planLines(context, plan)) sink(line);

    // R5 stop condition: an unrecorded path collision halts before any write.
    if (plan.collisions.length > 0 && !context.overwrite) {
      throw new YeahError(
        'foreign',
        `${plan.collisions.length} unrecorded path(s) under ${ORCH_REL} would be overwritten: ${plan.collisions.join(', ')}; rerun with --overwrite to authorize`,
      );
    }
    // R6 stop condition: a framework skill name Pi would also load from the
    // project stops init before any write.
    if (plan.duplicates.length > 0 && !context.overwrite) {
      throw new YeahError(
        'duplicate',
        `skill name collision with ${PROJECT_SKILLS_REL}: ${plan.duplicates.map((duplicate) => duplicate.name).join(', ')}; rerun with --overwrite to authorize`,
      );
    }

    let wrote = 0;
    if (!context.dryRun) {
      for (const entry of plan.writes) {
        writeEntry(project, entry);
        wrote += 1;
      }
      for (const rel of plan.retirements) retireEntry(project, rel);
      if (plan.seedWrite && plan.seed !== null) {
        writeEntry(project, plan.seed);
        wrote += 1;
      }
      // R1/R2: the deed records what this run placed, and a readable older record
      // is rewritten in place into the current schema.
      const previous = plan.record;
      const next = buildInitRecord(
        {
          sha: plan.sha,
          installedPaths: plan.entries.map((entry) => entry.destRel),
          initiatedAt: (previous?.initiatedAt ?? context.now().toISOString()),
        },
        previous,
      );
      const wroteRecord = writeInitRecord(project, next);
      sink(
        `record: ${initRecordPath(project)} sha=${next.shortSha}${wroteRecord ? ' (written)' : ' (unchanged)'}`,
      );
      if (plan.migrating) {
        sink(
          `migrated record: schema v${plan.onDiskSchemaVersion ?? 'none'} -> v${next.schemaVersion} in place`,
        );
      }
    }

    // R9: the launcher is a supported delivery form, so the first init names the
    // installed invocation and how to install the release tarball that carries it.
    // "First" is the run that found no readable record, because a corrupt record has
    // already lost that guidance.
    if (!context.dryRun && plan.recordState !== 'valid') {
      sink(
        'guidance: invoke it as `yeah <verb>`; install it with `npm i -g https://github.com/dimbrici/yet-another-harness/releases/latest/download/yeah.tgz`',
      );
    }

    if (plan.drift.length > 0) {
      sink(`error (drift): ${plan.drift.length} routing structure problem(s); framework files were still updated`);
      return { exitCode: EXIT_CODES.drift, wrote, retired: plan.retirements.length };
    }
    sink(
      `init: ${wrote} written, ${plan.unchanged.length} unchanged, ${plan.retirements.length} retired${context.dryRun ? ', dry-run' : ''} sha=${payload.shortSha} exit=0`,
    );
    return { exitCode: 0, wrote, retired: plan.retirements.length };
  } finally {
    if (payload.treeDir !== null) removeTree(payload.treeDir);
  }
}

// ------------------------------------------------------------------------ check

export function runCheck(context: RepoContext): RepoRun {
  const { project, sink } = context;
  checkNodeFloor(process.versions.node, sink);
  requireGitUnlessInstalled(context.frameworkRepo);
  assertProject(project);

  const state = readInitRecord(project);
  sink(`yeah check project=${project} record=${initRecordPath(project)}`);
  if (!state.exists) {
    sink(`check: fail — ${initRecordPath(project)} is absent; run yeah init to create the ownership deed`);
    return { exitCode: EXIT_CODES.drift, wrote: 0, retired: 0 };
  }
  if (state.corrupt) {
    sink(`check: fail — ${initRecordPath(project)} is unreadable (${state.detail}); run yeah init to repair it`);
    return { exitCode: EXIT_CODES.drift, wrote: 0, retired: 0 };
  }

  const record = state.record;
  if (state.needsMigration) {
    // R2: the bytes are not canonical, so the next `init` rewrites them in place.
    const from = state.onDiskSchemaVersion === record.schemaVersion ? 'same schema' : `schema v${state.onDiskSchemaVersion ?? 'none'}`;
    sink(`record: readable (${from}), rewritten in current form on the next init`);
  }

  // R4: the identity is the recorded commit, so `check` compares each local file
  // against the framework tree at that commit. Upstream moving ahead is `diff`'s
  // business and never fails a check.
  const recordedPayload = payloadAtCommit(context.frameworkRepo, record.sha);
  const driftLines: string[] = [];
  let frameworkRouting: string | null = null;
  try {
    for (const destRel of record.installedPaths) {
      assertRepoTouchable(project, destRel);
    }
    driftLines.push(...installedDrift(project, record));
    for (const entry of recordedPayload.entries) {
      if (!hasSameContent(absInProject(project, entry.destRel), entry)) {
        driftLines.push(`modified: ${entry.destRel}`);
      }
    }
    frameworkRouting = recordedPayload.frameworkRouting;
  } finally {
    if (recordedPayload.treeDir !== null) removeTree(recordedPayload.treeDir);
  }

  // R7: the space-owned seed decides its own structure; the framework's own text
  // only says which roles must appear in it.
  const routingAbs = absInProject(project, ROUTING_REL);
  const routingDrift = routingDriftLines(routingAbs, readTextIfExists(routingAbs), declaredRoles(frameworkRouting));

  for (const line of driftLines) sink(line);
  for (const line of routingDrift) sink(line);
  sink(`record: sha=${record.shortSha} paths=${record.installedPaths.length} table=${record.tableVersion}`);

  if (driftLines.length > 0) {
    sink(`check: fail — ${driftLines.length} local file(s) differ from framework sha=${record.shortSha}; exit=4`);
    return { exitCode: EXIT_CODES.drift, wrote: 0, retired: 0 };
  }
  if (routingDrift.length > 0) {
    sink(`check: fail — routing structure drift; sha=${record.shortSha} exit=4`);
    return { exitCode: EXIT_CODES.drift, wrote: 0, retired: 0 };
  }
  // R4: a match passes even when upstream has moved ahead — `diff` reports that.
  sink(`check: pass — every local file matches framework sha=${record.shortSha}; exit=0`);
  return { exitCode: 0, wrote: 0, retired: 0 };
}

// ------------------------------------------------------------------------- diff

export function runDiff(context: RepoContext): RepoRun {
  const { project, sink } = context;
  checkNodeFloor(process.versions.node, sink);
  requireGitUnlessInstalled(context.frameworkRepo);
  assertProject(project);

  const payload = payloadAtRef(context.frameworkRepo, context.ref);
  try {
    const state = readInitRecord(project);
    const record = state.exists && !state.corrupt ? state.record : null;
    if (record === null) {
      sink(`note: no readable ${initRecordPath(project)}; every payload path counts as added`);
    }

    const recorded = new Set(record?.installedPaths ?? []);
    const payloadRels = new Set(payload.entries.map((entry) => entry.destRel));
    const added: string[] = [];
    const modified: string[] = [];
    for (const entry of payload.entries) {
      if (!recorded.has(entry.destRel)) added.push(entry.destRel);
      else if (!hasSameContent(absInProject(project, entry.destRel), entry)) modified.push(entry.destRel);
    }
    const retired = [...recorded].filter((rel) => !payloadRels.has(rel)).sort();

    sink(`yeah diff project=${project} framework=${context.frameworkRepo} ref=${context.ref} sha=${payload.shortSha}`);
    const refNote = installedRefNote(context.frameworkRepo, context.ref, payload.shortSha);
    if (refNote !== null) sink(refNote);
    for (const rel of added) sink(`added: ${rel}`);
    for (const rel of modified) sink(`modified: ${rel}`);
    for (const rel of retired) sink(`retired: ${rel}`);
    sink(
      `diff: ${added.length} added, ${modified.length} modified, ${retired.length} retired; wrote nothing; sha=${payload.shortSha} exit=0`,
    );
    return { exitCode: 0, wrote: 0, retired: 0 };
  } finally {
    if (payload.treeDir !== null) removeTree(payload.treeDir);
  }
}
