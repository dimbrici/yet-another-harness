// A12: an older but readable record is rewritten in place into the current schema,
// deterministically (R2). A record the CLI cannot read is R3's territory, not this
// one (see claim-continue.test.ts).

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  INIT_RECORD,
  cleanup,
  cliEnv,
  makeFrameworkRepo,
  makeRepoProject,
  readInitRecordFile,
  repoArgs,
  runCli,
  tempDir,
} from './fixture.ts';

// The version 0 shape: unversioned, with the `paths` and `installedAt` spellings
// and no `schemaVersion`. A record like this must keep being readable forever.
type LegacyRecord = {
  tableVersion: string;
  sha: string;
  shortSha: string;
  installedAt: string;
  paths: string[];
};

function writeLegacy(project: string): LegacyRecord {
  const current = readInitRecordFile(project) as {
    tableVersion: string;
    sha: string;
    shortSha: string;
    initiatedAt: string;
    installedPaths: string[];
  };
  const legacy: LegacyRecord = {
    tableVersion: current.tableVersion,
    sha: current.sha,
    shortSha: current.shortSha,
    installedAt: current.initiatedAt,
    paths: current.installedPaths,
  };
  fs.writeFileSync(path.join(project, INIT_RECORD), `${JSON.stringify(legacy, null, 2)}\n`);
  return legacy;
}

test('migration: an older readable record is rewritten in place to the current schema', () => {
  const root = tempDir('record-migration');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);

    const legacy = writeLegacy(project);
    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^migrated record: schema v0 -> v1 in place$/m);

    const migrated = readInitRecordFile(project);
    // Exactly the documented field set, nothing extra carried over from v0.
    assert.deepEqual(Object.keys(migrated).sort(), [
      'initiatedAt',
      'installedPaths',
      'schemaVersion',
      'sha',
      'shortSha',
      'tableVersion',
    ]);
    assert.equal(migrated.schemaVersion, 1);
    assert.equal(migrated.sha, legacy.sha);
    assert.equal(migrated.shortSha, legacy.shortSha);
    // The same claim set and the same first-init timestamp survive the rewrite.
    assert.deepEqual(migrated.installedPaths, legacy.paths);
    assert.equal(migrated.initiatedAt, legacy.installedAt);
  } finally {
    cleanup(root);
  }
});

test('migration: the rewrite is deterministic — a second init produces the same bytes', () => {
  const root = tempDir('record-migration-repeat');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);

    writeLegacy(project);
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);
    const afterFirst = fs.readFileSync(path.join(project, INIT_RECORD), 'utf8');

    const second = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(second.code, 0, second.stdout);
    assert.doesNotMatch(second.stdout, /^migrated record: /m, 'already canonical');
    assert.equal(fs.readFileSync(path.join(project, INIT_RECORD), 'utf8'), afterFirst);
  } finally {
    cleanup(root);
  }
});

test('migration: a record already in the current schema is reported as canonical', () => {
  const root = tempDir('record-canonical');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);

    const run = runCli(repoArgs('check', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.doesNotMatch(run.stdout, /rewritten in current form/);
  } finally {
    cleanup(root);
  }
});
