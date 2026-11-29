// P1 fetch half: resolve a remote ref to a sha, then materialise that sha's
// payload into a caller-supplied staging dir. Nothing here writes to an owned
// destination; the only writes are the staging tree and a scratch checkout.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { collectPayload, type RepoFile } from './map.ts';
import {
  type RunResult,
  YeahError,
  ensureDir,
  removeTree,
  run,
  runOrThrow,
  sha256OfFile,
} from './util.ts';

export type ResolvedRef = {
  remote: string;
  ref: string;
  sha: string;
  shortSha: string;
};

export type PayloadFile = RepoFile & { stagingAbs: string };

export type Payload = {
  resolved: ResolvedRef;
  stagingDir: string;
  files: PayloadFile[];
};

const FULL_SHA = /^[0-9a-f]{40}$/;
const SHORT_SHA = /^[0-9a-f]{7,39}$/;

export function shortShaOf(sha: string): string {
  return sha.slice(0, 12);
}

function gitArgs(cwd: string | null, args: string[]): string[] {
  return cwd === null ? args : ['-C', cwd, ...args];
}

function git(cwd: string | null, args: string[]): RunResult {
  return run('git', gitArgs(cwd, args), {
    env: { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' },
  });
}

type RefRecord = { name: string; sha: string };

function parseLsRemote(text: string): RefRecord[] {
  const records: RefRecord[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const [sha, name] = trimmed.split('\t');
    if (name === undefined) continue;
    if (!FULL_SHA.test(sha)) continue;
    records.push({ name, sha });
  }
  return records;
}

function listRefs(remote: string, ref: string): RefRecord[] {
  const result = git(null, ['ls-remote', remote]);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-2).join(' | ');
    throw new YeahError(
      'fetch',
      `cannot reach remote ${remote} for ref ${ref}: ${detail || 'git ls-remote failed'}`,
    );
  }
  return parseLsRemote(result.stdout);
}

// resolveRef(remote, ref) -> {sha, shortSha}. A full sha is accepted as-is; a
// short sha is expanded only when it matches exactly one ref tip; a branch or
// tag name is looked up as a ref. There is deliberately no local-home fallback.
export function resolveRef(remote: string, ref: string): ResolvedRef {
  if (FULL_SHA.test(ref)) {
    return { remote, ref, sha: ref, shortSha: shortShaOf(ref) };
  }
  const records = listRefs(remote, ref);
  if (SHORT_SHA.test(ref)) {
    const matching = [...new Set(records.filter((r) => r.sha.startsWith(ref)).map((r) => r.sha))];
    if (matching.length === 1) {
      return { remote, ref, sha: matching[0], shortSha: shortShaOf(matching[0]) };
    }
    throw new YeahError(
      'fetch',
      matching.length === 0
        ? `unknown ref ${ref} on ${remote}: no ref tip starts with that sha`
        : `ambiguous short sha ${ref} on ${remote}: ${matching.length} ref tips match`,
    );
  }
  const candidates = [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`];
  for (const candidate of candidates) {
    const match = records.find((r) => r.name === candidate);
    if (match) return { remote, ref, sha: match.sha, shortSha: shortShaOf(match.sha) };
  }
  // A bare "main" can also arrive as "refs/heads/main" from the caller.
  const byName = records.find((r) => r.name === ref);
  if (byName) return { remote, ref, sha: byName.sha, shortSha: shortShaOf(byName.sha) };
  throw new YeahError(
    'fetch',
    `unknown ref ${ref} on ${remote}: no branch or tag with that name (${
      records.length === 0 ? 'remote has no refs' : 'see git ls-remote'
    })`,
  );
}

export type MaterializeOptions = {
  workRoot?: string; // where the scratch checkout lives; defaults to os.tmpdir()
  keepWork?: boolean; // leave the scratch checkout behind (diagnostics only)
  // Test-only fault injection: fail after the scratch repo is initialised and
  // before any object is fetched, simulating a fetch that dies mid-run.
  faultBeforeCheckout?: boolean;
};

export function materialize(
  resolved: ResolvedRef,
  stagingDir: string,
  options: MaterializeOptions = {},
): Payload {
  const workRoot = options.workRoot ?? os.tmpdir();
  ensureDir(stagingDir);
  const work = fs.mkdtempSync(path.join(workRoot, 'yeah-fetch-'));
  try {
    runOrThrow('fetch', 'git init', 'git', ['init', '--quiet', work]);
    if (options.faultBeforeCheckout === true) {
      throw new YeahError(
        'fetch',
        `fault injection: aborting ${resolved.shortSha} before the fetch completes`,
      );
    }
    runOrThrow('fetch', 'git remote add', 'git', ['-C', work, 'remote', 'add', 'origin', resolved.remote]);

    // Fetch the resolved commit itself; when a server refuses sha wants, fall
    // back to fetching the named ref and require the sha to be present.
    let fetched = git(work, ['fetch', '--quiet', 'origin', resolved.sha]);
    if (fetched.code !== 0) {
      const detail = (fetched.stderr || fetched.stdout).trim().split('\n').slice(-2).join(' | ');
      fetched = git(work, ['fetch', '--quiet', 'origin', resolved.ref]);
      if (fetched.code !== 0) {
        const second = (fetched.stderr || fetched.stdout).trim().split('\n').slice(-2).join(' | ');
        throw new YeahError(
          'fetch',
          `cannot fetch ${resolved.sha} (ref ${resolved.ref}) from ${resolved.remote}: ${detail} / ${second}`,
        );
      }
    }

    const commit = git(work, ['rev-parse', '--verify', `${resolved.sha}^{commit}`]);
    if (commit.code !== 0) {
      throw new YeahError(
        'fetch',
        `remote ${resolved.remote} does not contain commit ${resolved.sha} for ref ${resolved.ref}`,
      );
    }

    runOrThrow('fetch', 'git checkout', 'git', [
      '-c',
      'advice.detachedHead=false',
      '-C',
      work,
      'checkout',
      '--quiet',
      '--detach',
      resolved.sha,
    ]);

    const head = git(work, ['rev-parse', 'HEAD']);
    if (head.code !== 0 || head.stdout.trim() !== resolved.sha) {
      throw new YeahError(
        'fetch',
        `checked-out commit ${head.stdout.trim()} is not the resolved sha ${resolved.sha}: the ref moved mid-run`,
      );
    }

    const expected = collectPayload(work);
    if (expected.length === 0) {
      throw new YeahError('fetch', `payload at ${resolved.shortSha} is empty`);
    }

    const files: PayloadFile[] = [];
    for (const file of expected) {
      const sourceAbs = path.join(work, file.sourcePath);
      if (!fs.existsSync(sourceAbs)) {
        throw new YeahError('fetch', `payload incomplete: ${file.sourcePath} missing from ${resolved.shortSha}`);
      }
      const stagingAbs = path.join(stagingDir, file.sourcePath);
      ensureDir(path.dirname(stagingAbs));
      fs.copyFileSync(sourceAbs, stagingAbs);
      const mode = file.exec ? 0o755 : 0o644;
      fs.chmodSync(stagingAbs, mode);
      const copied = sha256OfFile(stagingAbs);
      if (copied !== file.sha256) {
        throw new YeahError(
          'fetch',
          `staged copy of ${file.sourcePath} does not hash to the checked-out blob (${copied} != ${file.sha256})`,
        );
      }
      files.push({ ...file, mode, stagingAbs });
    }
    return { resolved, stagingDir, files };
  } finally {
    if (options.keepWork !== true) removeTree(work);
  }
}
