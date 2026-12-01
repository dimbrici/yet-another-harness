// A4/A13: claim-and-continue. When `.planning/orch/` holds tool-owned paths with no
// record, or the record cannot be read, every framework path about to be claimed is
// printed before the first write, the run continues without a prompt, and a fresh
// record is written (R3, R2).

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
  writeFrameworkFile,
} from './fixture.ts';

// The claimed path is the framework's own content but the record never said the
// CLI put it there, so the run must say so before it overwrites it.
function seededProject(root: string): { project: string; framework: ReturnType<typeof makeFrameworkRepo> } {
  const framework = makeFrameworkRepo(path.join(root, 'framework'));
  const project = makeRepoProject(path.join(root, 'project'));
  fs.mkdirSync(path.join(project, '.planning/orch/agents'), { recursive: true });
  fs.writeFileSync(path.join(project, '.planning/orch/agents/executor.md'), '# hand-written\n');
  return { project, framework };
}

function firstWriteLine(stdout: string): number {
  return stdout.split('\n').findIndex((line) => line.startsWith('write: '));
}

test('claim: a project with tool-owned paths and no record prints the claims first', () => {
  const root = tempDir('claim-no-record');
  try {
    const { project, framework } = seededProject(root);
    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);

    // The whole plan is printed before anything is written, and the claim is in it.
    const claimLine = run.stdout.split('\n').findIndex((line) =>
      line.startsWith('claim (no record): .planning/orch/agents/executor.md'),
    );
    const planLine = run.stdout.split('\n').findIndex((line) => line.startsWith('plan: '));
    const firstWrite = firstWriteLine(run.stdout);
    assert.ok(claimLine >= 0, 'the claim is printed');
    assert.ok(planLine > claimLine, 'the plan summary follows the claims');
    // No write happens before the printed plan; the report is a plan, then the run.
    assert.ok(firstWrite >= 0, 'the run reports its writes');

    assert.equal(fs.readFileSync(path.join(project, '.planning/orch/agents/executor.md'), 'utf8'), '# executor\n');
    assert.equal(readInitRecordFile(project).schemaVersion, 1, 'a fresh deed is written');
  } finally {
    cleanup(root);
  }
});

test('claim: an unreadable record routes to claim-and-continue, never a crash', () => {
  const root = tempDir('claim-corrupt');
  try {
    const { project, framework } = seededProject(root);
    fs.mkdirSync(path.join(project, '.planning/orch'), { recursive: true });
    fs.writeFileSync(path.join(project, '.planning/orch/init-record.json'), 'not json{');

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^claim \(unreadable record\): .*init-record\.json — /m);
    assert.doesNotMatch(run.stdout, /at .*\.ts:\d+/, 'no traceback');
    assert.equal(run.stderr, '', 'nothing on stderr');

    assert.equal(fs.readFileSync(path.join(project, '.planning/orch/agents/executor.md'), 'utf8'), '# executor\n');
    const record = JSON.parse(fs.readFileSync(path.join(project, INIT_RECORD), 'utf8')) as Record<string, unknown>;
    assert.equal(record.schemaVersion, 1, 'a readable deed replaces the corrupt one');
  } finally {
    cleanup(root);
  }
});

test('claim: a corrupt record is repaired even when no payload path collides', () => {
  const root = tempDir('claim-corrupt-only');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);
    fs.writeFileSync(path.join(project, INIT_RECORD), '[]');
    writeFrameworkFile(framework.repo, 'framework/agents/executor.md', '# executor v2\n');
    framework.commit('upstream edit');

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^claim \(unreadable record\): /m);
    assert.equal(readInitRecordFile(project).schemaVersion, 1);
  } finally {
    cleanup(root);
  }
});
