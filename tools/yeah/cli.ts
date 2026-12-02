// yeah — install the machine-home payload from a git remote, and install, check
// or preview the framework payload inside one consumer repository.
//
// Direct invocation works (`node tools/yeah/cli.ts <verb>`); the installed launcher
// (`yeah <verb>`) is the settled delivery form, cut into a bundle by
// `tools/yeah/install-global.ts` and put on PATH with `npm install -g`.
//
// Every machine-home run prints the resolved short sha, including runs that fail.
// When the ref cannot be resolved at all, it prints `sha=unresolved` and says why.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { apply, writeInstallRecord } from './apply.ts';
import {
  CHECK_IDENTITIES,
  checkPrerequisites,
  expectedFromPayload,
  inspectHome,
  readInstallRecord,
  type CheckIdentity,
} from './inspect.ts';
import { formatCheck, planApply, listLimit } from './plan.ts';
import { repoExitCode, runCheck, runDiff, runInit, type RepoContext } from './repo.ts';
import { materialize, resolveRef } from './source.ts';
import { EXIT_CODES, YeahError, exitCodeFor, removeTree, run } from './util.ts';

const REPO_DIR = path.resolve(import.meta.dirname, '..', '..');

// `install` and machine-home `check` reach a git remote; `init`, repo `check` and
// `diff` work on one consumer repository from a local framework checkout.
type Verbs = 'install' | 'check' | 'init' | 'diff';

const REPO_VERBS: Verbs[] = ['init', 'diff'];

type Options = {
  verb: Verbs;
  remote: string;
  remoteOrigin: string | null;
  ref: string;
  home: string;
  project: string;
  frameworkRepo: string;
  identity: CheckIdentity;
  allowExtensionsRoot: boolean;
  keepOldCopies: boolean;
  dryRun: boolean;
  overwrite: boolean;
  fault: string | null;
  help: boolean;
};

export function usage(): string[] {
  return [
    'yeah — install and check the orch framework payload from a git remote',
    '',
    'usage:',
    '  yeah install --identity <recorded|current-ref> [options]',
    '  yeah check   --identity <recorded|current-ref> [options]',
    '  yeah init    [--project <dir>] [--framework <checkout>] [--ref <ref>]',
    '               [--dry-run] [--overwrite]',
    '  yeah check   [--project <dir>] [--framework <checkout>]   repo mode',
    '  yeah diff    [--project <dir>] [--framework <checkout>] [--ref <ref>]   repo mode',
    '  yeah --help',
    '',
    'Without --identity, `check` inspects the consumer repository against its own',
    'init-record.json and needs no remote. With --identity it is machine-home mode.',
    '',
    'options:',
    '  --identity <mode>       comparison identity. Required: Gate 2 (recorded sha',
    '                          versus current ref) is open, so this tool does not',
    '                          choose for you. `recorded` compares against the last',
    '                          install record and warns when the ref is newer;',
    '                          `current-ref` compares against the ref as fetched now.',
    '  --remote <path|url>     payload remote (default: origin URL of this repository)',
    '  --ref <ref>             ref to resolve (default: main)',
    '  --home <dir>            target home (default: $HOME)',
    '  --project <dir>         consumer project (default: cwd). Machine-home verbs use',
    '                          it for duplicate detection; repo verbs install into it.',
    '  --framework <dir>       local framework checkout repo verbs read (default: the',
    '                          checkout this CLI runs from). Repo verbs never use a',
    '                          network remote.',
    '  --dry-run               repo verbs: print the complete plan and write nothing',
    '  --overwrite             repo verbs: allow overwriting colliding files. The',
    '                          routing file stays seed-only even with this flag.',
    '  --allow-extensions-root write the gated extensions root (Gate 1, QP-009 / T248).',
    '                          Without this the root is inspected and deferred;',
    '                          install never touches it and check still reports its drift.',
    '  --keep-old             keep the .old copies left by a replaced root',
    '  --fault <point>        test only: after-resolve | before-checkout | after-root:<id>',
    '',
    'exit codes:',
    ...Object.entries(EXIT_CODES).map(([kind, code]) => `  ${String(code).padStart(2)}  ${kind}`),
  ];
}

// One predicate for both the parse gate and the dispatch, so the two cannot drift.
// The verb split (R4). `init` and `diff` are repo verbs outright. `check` is one
// verb with two targets, told apart by `--identity`: machine-home `check` requires it
// (Gate 2 is open, so this tool does not choose an identity), repo `check` takes it
// never. One mode, one meaning — never an overloaded flag.
function isRepoMode(options: Options): boolean {
  if (options.verb === 'init' || options.verb === 'diff') return true;
  return options.verb === 'check' && options.identity === null;
}

function takeValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new YeahError('usage', `${flag} needs a value`);
  }
  return value;
}

export function parseArgs(argv: string[]): Options {
  if (argv.length === 0) throw new YeahError('usage', 'no verb given');
  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') {
    return {
      verb: 'check',
      remote: '',
      remoteOrigin: null,
      ref: 'main',
      home: os.homedir(),
      project: process.cwd(),
      frameworkRepo: REPO_DIR,
      identity: 'current-ref',
      allowExtensionsRoot: false,
      keepOldCopies: false,
      dryRun: false,
      overwrite: false,
      fault: null,
      help: true,
    };
  }
  if (first !== 'install' && first !== 'check' && first !== 'init' && first !== 'diff') {
    throw new YeahError('usage', `unknown verb ${JSON.stringify(first)}; expected install, check, init or diff`);
  }

  const options: Options = {
    verb: first,
    remote: '',
    remoteOrigin: null,
    ref: 'main',
    home: os.homedir(),
    project: process.cwd(),
    frameworkRepo: REPO_DIR,
    identity: null as unknown as CheckIdentity,
    allowExtensionsRoot: false,
    keepOldCopies: false,
    dryRun: false,
    overwrite: false,
    fault: null,
    help: false,
  };

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--remote':
        options.remote = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--ref':
        options.ref = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--home':
        options.home = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--project':
        options.project = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--framework':
        options.frameworkRepo = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--overwrite':
        options.overwrite = true;
        break;
      case '--identity': {
        const value = takeValue(argv, i, arg);
        if (!CHECK_IDENTITIES.includes(value as CheckIdentity)) {
          throw new YeahError(
            'usage',
            `unknown identity ${JSON.stringify(value)}; expected one of ${CHECK_IDENTITIES.join(', ')}`,
          );
        }
        options.identity = value as CheckIdentity;
        i += 1;
        break;
      }
      case '--allow-extensions-root':
        options.allowExtensionsRoot = true;
        break;
      case '--keep-old':
        options.keepOldCopies = true;
        break;
      case '--fault':
        options.fault = takeValue(argv, i, arg);
        i += 1;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new YeahError('usage', `unknown option ${JSON.stringify(arg)}`);
    }
  }

  if (options.help) return options;
  if (isRepoMode(options)) {
    // Repo mode: one consumer repository, no remote, no machine home.
    if (options.remote !== '') {
      throw new YeahError(
        'usage',
        `${options.verb} reads the local framework checkout given by --framework; --remote belongs to install and machine-home check`,
      );
    }
    return options;
  }
  // Repo-only flags on a machine-home verb are a usage error, never silently ignored.
  for (const flag of [options.dryRun ? '--dry-run' : '', options.overwrite ? '--overwrite' : '']) {
    if (flag !== '') {
      throw new YeahError(
        'usage',
        `${flag} applies to repo verbs (init, diff, repo check); ${options.verb} has no preview and no overwrite`,
      );
    }
  }
  if (options.identity === null) {
    throw new YeahError(
      'usage',
      '--identity is required: Gate 2 (recorded sha versus current ref) is open and this tool does not choose',
    );
  }
  if (options.remote === '') {
    options.remoteOrigin = originUrl();
    options.remote = options.remoteOrigin ?? '';
    if (options.remote === '') {
      throw new YeahError(
        'usage',
        `no --remote given and ${REPO_DIR} has no origin remote to read the payload from`,
      );
    }
  }
  return options;
}

function originUrl(): string | null {
  try {
    const result = run('git', ['-C', REPO_DIR, 'remote', 'get-url', 'origin']);
    if (result.code !== 0) return null;
    const url = result.stdout.trim();
    return url === '' ? null : url;
  } catch {
    return null;
  }
}

function print(lines: string[]): void {
  for (const line of lines) process.stdout.write(`${line}\n`);
}

function describeRepositories(options: Options): string[] {
  const origin = options.remoteOrigin === null ? '' : ` (origin of ${REPO_DIR})`;
  return [`yeah ${options.verb} identity=${options.identity}`, `remote=${options.remote}${origin}`, `ref=${options.ref}`];
}

function repoContext(options: Options): RepoContext {
  return {
    project: path.resolve(options.project),
    frameworkRepo: path.resolve(options.frameworkRepo),
    ref: options.ref,
    dryRun: options.dryRun,
    overwrite: options.overwrite,
    now: () => new Date(),
    sink: (line) => process.stdout.write(`${line}\n`),
  };
}

// Repo mode runs before any machine-home prerequisite: it needs git and node, but
// never a launcher directory or a remote (§R4, R9).
function runRepoVerb(options: Options): number {
  try {
    const context = repoContext(options);
    if (options.verb === 'init') return runInit(context).exitCode;
    if (options.verb === 'diff') return runDiff(context).exitCode;
    return runCheck(context).exitCode;
  } catch (error) {
    const kind = error instanceof YeahError ? error.kind : 'internal';
    const message = error instanceof Error ? error.message : String(error);
    print([`error (${kind}): ${message}`]);
    return repoExitCode(error);
  }
}

function stagingDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yeah-stage-'));
}

export function main(argv: string[]): number {
  let options: Options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error instanceof YeahError) {
      print([`yeah: ${error.message}`, 'sha=unresolved', '', ...usage()]);
      return exitCodeFor(error.kind);
    }
    print([`yeah: ${error instanceof Error ? error.message : String(error)}`, 'sha=unresolved']);
    return EXIT_CODES.internal;
  }

  if (options.help) {
    print(usage());
    return 0;
  }

  // Repo mode: `init`/`diff` always; `check` when no --identity was given, which
  // is what makes repo `check` and machine-home `check` two distinguishable runs.
  if (isRepoMode(options)) return runRepoVerb(options);

  const prerequisites = checkPrerequisites(options.home, process.env);
  if (prerequisites.missing.length > 0) {
    // Without git the ref cannot be resolved, so there is no short sha to print.
    print([
      ...describeRepositories(options),
      'sha=unresolved',
      ...prerequisites.missing.map((item) => `prerequisite missing: ${item}`),
    ]);
    return EXIT_CODES.prerequisite;
  }

  let resolved;
  try {
    resolved = resolveRef(options.remote, options.ref);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = error instanceof YeahError ? error.kind : 'internal';
    print([...describeRepositories(options), 'sha=unresolved', `error (${kind}): ${message}`]);
    return exitCodeFor(kind);
  }

  print([
    ...describeRepositories(options),
    `sha=${resolved.shortSha} (${resolved.sha})`,
    `home=${path.resolve(options.home)}`,
    `project=${path.resolve(options.project)}`,
  ]);

  if (options.fault === 'after-resolve') {
    print([
      `error (fetch): fault injection: aborting after ${resolved.shortSha} resolved, before any fetch or write`,
    ]);
    return EXIT_CODES.fetch;
  }

  const stage = stagingDir();
  try {
    let payloadSha = resolved.sha;
    let stale: { recordedSha: string; currentSha: string } | null = null;
    if (options.identity === 'recorded') {
      const record = readInstallRecord(options.home);
      if (record.sha !== null && record.sha !== resolved.sha) {
        stale = { recordedSha: record.sha, currentSha: resolved.sha };
        payloadSha = record.sha;
      }
    }

    const target =
      payloadSha === resolved.sha
        ? resolved
        : { ...resolveRef(options.remote, payloadSha), ref: payloadSha };

    const payload = materialize(target, stage, {
      faultBeforeCheckout: options.fault === 'before-checkout',
    });

    const expected = expectedFromPayload(payload, {
      home: options.home,
      project: options.project,
      identity: options.identity,
    });
    const report = inspectHome(expected, { stale });

    if (options.verb === 'check') {
      const notes: string[] = [];
      if (
        options.allowExtensionsRoot === false &&
        report.extensions.present === false &&
        report.roots.some((root) => root.gate !== null)
      ) {
        notes.push(
          'a gated root is not installed; install needs --allow-extensions-root (Gate 1) to write it',
        );
      }
      const check = formatCheck(report, { notes });
      print(check.lines);
      return check.exitCode;
    }

    const plan = planApply(report, { allowGatedExtensions: options.allowExtensionsRoot });
    const planLines = plan.notes.map((note) => `note: ${note}`);
    if (plan.kind === 'blocked') {
      for (const blocked of plan.blocked) planLines.push(`blocked (${blocked.kind}): ${blocked.detail}`);
      planLines.push(`install: blocked sha=${resolved.shortSha} exit=${plan.exitCode}`);
      print(planLines);
      return plan.exitCode;
    }
    if (plan.kind === 'no-op') {
      // The tree already matches, but the record is what `check --identity recorded`
      // compares against, so an absent or corrupt one is repaired here rather than
      // leaving a home that install just called consistent failing its own check.
      if (options.identity === 'recorded') {
        const recordAbs = writeInstallRecord(options.home, options.project, payload.resolved);
        if (recordAbs !== null) planLines.push(`record: ${recordAbs}`);
      }
      planLines.push(`install: no changes; every owned destination matches sha=${resolved.shortSha}`);
      print(planLines);
      return 0;
    }
    print(planLines);

    const faultRoot = options.fault?.startsWith('after-root:') ? options.fault.slice('after-root:'.length) : undefined;
    const applied = apply(
      plan,
      payload,
      { home: options.home, project: options.project, identity: options.identity },
      { faultAfterRoot: faultRoot, keepOldCopies: options.keepOldCopies },
    );

    // One array, one write: a `print(someString)` call would write the string
    // character by character, because `print` iterates its argument.
    const reportLines: string[] = [];
    for (const root of applied.roots) {
      reportLines.push(
        `root ${root.id}: ${root.status} ${root.destAbs} (+${root.added.length} ~${root.changed.length} -${root.removed.length})`,
      );
      if (root.removed.length > 0) reportLines.push(`  removed: ${listLimit(root.removed)}`);
      if (root.changed.length > 0) reportLines.push(`  replaced: ${listLimit(root.changed)}`);
    }
    for (const file of applied.files) reportLines.push(`file ${file.id}: ${file.status} ${file.destAbs}`);
    for (const seed of applied.seeds) reportLines.push(`seed ${seed.id}: ${seed.status} ${seed.destAbs}`);
    for (const deferred of applied.deferred) reportLines.push(`deferred: ${deferred} (gated root, no authority given)`);
    for (const note of applied.notes) reportLines.push(`note: ${note}`);
    if (applied.recordPath !== null) reportLines.push(`record: ${applied.recordPath}`);
    reportLines.push(`install: complete sha=${resolved.shortSha}`);
    print(reportLines);
    return 0;
  } catch (error) {
    const kind = error instanceof YeahError ? error.kind : 'internal';
    const message = error instanceof Error ? error.message : String(error);
    print([`error (${kind}): ${message}`]);
    return exitCodeFor(kind);
  } finally {
    removeTree(stage);
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
