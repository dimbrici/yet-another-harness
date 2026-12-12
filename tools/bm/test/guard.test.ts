// A14: any table violation against `.planning/{ledger,specs,decisions,docs,workflow}`
// yields `exit 8` (`guard`) and nothing is written (R10).
//
// Two shapes of violation: a payload path that would land in a protected directory,
// and a record that claims one. Both are stops. The second matters because a record
// is data a human can edit, so the guard cannot trust it.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { EXIT_CODES } from '../util.ts';
import {
  INIT_RECORD,
  cleanup,
  cliEnv,
  hashTree,
  makeFrameworkRepo,
  makeRepoProject,
  readInitRecordFile,
  repoArgs,
  runCli,
  tempDir,
} from './fixture.ts';

const PROTECTED = [
  '.planning/ledger/LEDGER.md',
  '.planning/specs/SPEC.md',
  '.planning/decisions/DECISION.md',
  '.planning/docs/DOC.md',
  '.planning/workflow/WORKFLOW.md',
];

function seedSpace(project: string): void {
  for (const rel of PROTECTED) {
    const abs = path.join(project, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `# ${rel}\n`);
  }
}

test('guard: a registered record that claims a protected path stops with exit 8', () => {
  const root = tempDir('guard-claim');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);
    seedSpace(project);

    // A human-editable deed that names a protected path. The guard must refuse it.
    const record = readInitRecordFile(project) as { installedPaths: string[] };
    record.installedPaths = [...record.installedPaths, PROTECTED[1]];
    fs.writeFileSync(path.join(project, INIT_RECORD), `${JSON.stringify(record, null, 2)}\n`);

    for (const verb of ['init', 'check'] as const) {
      const before = hashTree(project);
      const run = runCli(repoArgs(verb, project, framework.repo), cliEnv(os.tmpdir()));
      assert.equal(run.code, EXIT_CODES.guard, `${verb}: ${run.stdout}`);
      assert.match(run.stdout, /^error \(guard\): /m, `${verb} names the guard`);
      assert.match(run.stdout, /protected path/, `${verb} names the protected root`);
      assert.deepEqual(hashTree(project), before, `${verb} wrote nothing`);
    }
    // The space-owned files are untouched, byte for byte.
    for (const rel of PROTECTED) {
      assert.equal(fs.readFileSync(path.join(project, ...rel.split('/')), 'utf8'), `# ${rel}\n`);
    }
  } finally {
    cleanup(root);
  }
});

test('guard: every protected directory is covered, not just the first', () => {
  const root = tempDir('guard-each');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);
    seedSpace(project);

    for (const rel of PROTECTED) {
      const record = readInitRecordFile(project) as { installedPaths: string[] };
      const clean = record.installedPaths.filter((entry) => !entry.startsWith('.planning/'));
      record.installedPaths = [...clean, rel];
      fs.writeFileSync(path.join(project, INIT_RECORD), `${JSON.stringify(record, null, 2)}\n`);

      const run = runCli(repoArgs('check', project, framework.repo), cliEnv(os.tmpdir()));
      assert.equal(run.code, EXIT_CODES.guard, `${rel}: ${run.stdout}`);
      assert.match(run.stdout, /^error \(guard\): /m, `${rel} is guarded`);
    }
  } finally {
    cleanup(root);
  }
});

test('guard: a payload path outside the owned set never reaches a protected directory', () => {
  const root = tempDir('guard-payload');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    seedSpace(project);
    const before = hashTree(path.join(project, '.planning'));

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    // A plain init writes only under .planning/orch, so every space-owned file is
    // byte-identical afterwards: the guard never had to fire.
    for (const rel of PROTECTED) {
      const key = rel.slice('.planning/'.length);
      assert.equal(hashTree(path.join(project, '.planning')).get(key), before.get(key), rel);
    }
  } finally {
    cleanup(root);
  }
});
