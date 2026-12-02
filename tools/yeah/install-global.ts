// Cut a self-sufficient copy of this tool plus the framework payload it installs,
// so `yeah` works from a plain directory with no git checkout behind it.
//
// The copy carries `.yeah-framework.json` naming the commit it was cut from.
// repo.ts reads that marker instead of asking git for the commit, so an installed
// root resolves the same shas a checkout would. Not a `yeah` verb: it packages
// the tool, it does not act on a project.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectPayload } from './map.ts';
import { shortShaOf } from './source.ts';
import { ensureDir, removeTree, run, writeFileAtomic } from './util.ts';

export const FRAMEWORK_MARKER = '.yeah-framework.json';

// The launcher a shell can put on PATH. Resolves symlinks so an installed copy
// works through a link, and honours an explicit $YEAH_FRAMEWORK override.
const LAUNCHER = `#!/usr/bin/env bash
set -euo pipefail
self="$(readlink -f "\${BASH_SOURCE[0]}" 2>/dev/null || echo "\${BASH_SOURCE[0]}")"
root="$(cd "$(dirname "$self")/.." && pwd)"
framework="\${YEAH_FRAMEWORK:-$root}/framework"
# The parser wants the verb first, so the framework flag is spliced in after it.
verb="\${1:-}"
if [ "$#" -gt 0 ]; then shift; fi
exec node "$root/yeah/cli.ts" "$verb" --framework "$framework" "$@"
`;

export interface InstallGlobalOptions {
  // The git checkout to cut from.
  readonly sourceRepo: string;
  // The directory that becomes self-sufficient (holds yeah/ and framework/).
  readonly destDir: string;
  readonly dryRun?: boolean;
}

export function installGlobal(options: InstallGlobalOptions): { sha: string; files: number } {
  const sha = resolveHead(options.sourceRepo);
  const payload = collectPayload(options.sourceRepo);
  if (payload.length === 0) {
    throw new Error('framework payload is empty; refusing to install a hole');
  }
  if (options.dryRun === true) return { sha, files: payload.length };

  const yeahDest = path.join(options.destDir, 'yeah');
  const frameworkDest = path.join(options.destDir, 'framework');
  removeTree(yeahDest);
  removeTree(frameworkDest);
  ensureDir(yeahDest);
  ensureDir(frameworkDest);

  // The tool itself: sibling modules plus its module-type package.json.
  const toolDir = path.dirname(fileURLToPath(import.meta.url));
  for (const name of fs.readdirSync(toolDir)) {
    if (!name.endsWith('.ts') && name !== 'package.json') continue;
    if (name === 'install-global.ts') continue;
    fs.copyFileSync(path.join(toolDir, name), path.join(yeahDest, name));
  }

  // The framework payload, byte-for-byte as it would be installed.
  for (const file of payload) {
    const dest = path.join(frameworkDest, file.sourcePath);
    ensureDir(path.dirname(dest));
    fs.copyFileSync(path.join(options.sourceRepo, file.sourcePath), dest);
    if (file.exec) fs.chmodSync(dest, 0o755);
  }

  // npm reads a package.json at the bundle root, not in yeah/: it declares the
  // bin it links into the global prefix and carries `type: module` down to the
  // .ts entry point, which Node strips at run time.
  writeFileAtomic(
    path.join(options.destDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'yeah',
        version: '0.0.0',
        private: true,
        type: 'module',
        bin: { yeah: 'bin/yeah' },
      },
      null,
      2,
    )}\n`,
    0o644,
  );

  writeFileAtomic(
    path.join(options.destDir, FRAMEWORK_MARKER),
    `${JSON.stringify({ schemaVersion: 1, sha, shortSha: shortShaOf(sha) }, null, 2)}\n`,
    0o644,
  );
  writeFileAtomic(path.join(options.destDir, 'bin', 'yeah'), LAUNCHER, 0o755);
  return { sha, files: payload.length };
}

function resolveHead(repo: string): string {
  const result = run('git', ['-C', repo, 'rev-parse', 'HEAD']);
  if (result.code !== 0) {
    throw new Error(`cannot resolve HEAD of ${repo}: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

if (import.meta.main === true) {
  const [sourceRepo, destDir, ...rest] = process.argv.slice(2);
  if (sourceRepo === undefined || destDir === undefined) {
    console.error('usage: node tools/yeah/install-global.ts <source-repo> <dest-dir> [--dry-run]');
    process.exit(1);
  }
  const dryRun = rest.includes('--dry-run');
  const outcome = installGlobal({ sourceRepo, destDir, dryRun });
  console.log(
    dryRun
      ? `install-global: would cut ${outcome.files} framework files at ${shortShaOf(outcome.sha)} into ${destDir}`
      : `install-global: cut ${outcome.files} framework files at ${shortShaOf(outcome.sha)} into ${destDir}`,
  );
}
