// Writes `.yeah-framework.json` at the package root for `npm pack` / `npm publish`
// (`prepack`), naming the commit the package is built from, so an installed package
// resolves the same shas a checkout does. `--remove` (`postpack`) deletes it again,
// so a checkout never looks like an installed root afterwards: repo.ts treats a
// framework root carrying the marker as an installed copy.
//
// Runs only from a checkout, never bundled into dist/. Plain Node type stripping:
// erasable TypeScript only, `.ts` import extensions.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { INSTALLED_FRAMEWORK_MARKER } from './repo.ts';
import { shortShaOf } from './source.ts';
import { isEntryPoint, run, writeFileAtomic } from './util.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

export function writeMarker(root: string): { sha: string; shortSha: string; path: string } {
  const toplevel = run('git', ['-C', root, 'rev-parse', '--show-toplevel']);
  const head = run('git', ['-C', root, 'rev-parse', 'HEAD']);
  if (
    toplevel.code !== 0 ||
    head.code !== 0 ||
    fs.realpathSync(toplevel.stdout.trim()) !== fs.realpathSync(root)
  ) {
    throw new Error(
      `write-marker: ${root} is not a git checkout; the marker names the commit a package is built from, so it can only be written from one`,
    );
  }
  const sha = head.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`write-marker: git rev-parse HEAD returned an unexpected value: ${sha}`);
  }
  const shortSha = shortShaOf(sha);
  const markerPath = path.join(root, INSTALLED_FRAMEWORK_MARKER);
  const text = `${JSON.stringify({ schemaVersion: 1, sha, shortSha }, null, 2)}\n`;
  writeFileAtomic(markerPath, text, 0o644);
  return { sha, shortSha, path: markerPath };
}

export function removeMarker(root: string): void {
  fs.rmSync(path.join(root, INSTALLED_FRAMEWORK_MARKER), { force: true });
}

if (isEntryPoint(import.meta.main, import.meta.url)) {
  if (process.argv.includes('--remove')) {
    removeMarker(ROOT);
  } else {
    try {
      const { shortSha, path: markerPath } = writeMarker(ROOT);
      console.log(`write-marker: ${shortSha} -> ${markerPath}`);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  }
}
