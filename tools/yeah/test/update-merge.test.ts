// A3: update with a valid record — per-file merge-apply, framework wins, dropped
// upstream files retired, repo-authored extras kept untracked, local edits inside
// framework-owned files overwritten (R5).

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
  removeFrameworkFile,
  repoArgs,
  runCli,
  tempDir,
  writeFrameworkFile,
} from './fixture.ts';

test('update: framework wins, dropped paths retire, and repo extras stay', () => {
  const root = tempDir('update-merge');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    const first = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(first.code, 0, first.stdout);

    const owned = path.join(project, '.planning/orch/agents/executor.md');
    const extra = path.join(project, '.planning/orch/skills/make-plan/local-notes.md');
    fs.writeFileSync(owned, '# locally edited\n');
    fs.writeFileSync(extra, '# mine\n');

    // Upstream renames one workflow template and edits one agent document.
    removeFrameworkFile(framework.repo, 'framework/skills/make-plan/templates/task.md');
    writeFrameworkFile(framework.repo, 'framework/skills/make-plan/templates/plan.md', '# plan\n');
    writeFrameworkFile(framework.repo, 'framework/agents/executor.md', '# executor v2\n');
    framework.commit('upstream rename and edit');

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);

    assert.equal(fs.readFileSync(owned, 'utf8'), '# executor v2\n', 'the framework document wins');
    assert.equal(fs.existsSync(extra), true, 'a repo-authored extra is kept');
    assert.equal(fs.readFileSync(extra, 'utf8'), '# mine\n', 'and never overwritten');
    assert.equal(
      fs.existsSync(path.join(project, '.planning/orch/skills/make-plan/templates/task.md')),
      false,
      'the dropped upstream path is retired',
    );
    assert.equal(
      fs.readFileSync(path.join(project, '.planning/orch/skills/make-plan/templates/plan.md'), 'utf8'),
      '# plan\n',
    );
    assert.match(run.stdout, /^keep \(repo-authored, untracked\): \.planning\/orch\/skills\/make-plan\/local-notes\.md$/m);

    const record = readInitRecordFile(project);
    const paths = record.installedPaths as string[];
    assert.equal(paths.includes('.planning/orch/skills/make-plan/templates/task.md'), false);
    assert.equal(paths.includes('.planning/orch/skills/make-plan/templates/plan.md'), true);
    assert.equal(paths.includes('.planning/orch/skills/make-plan/local-notes.md'), false, 'extras are untracked');
    assert.equal(record.sha, framework.sha(), 'the deed names the commit it installed');
  } finally {
    cleanup(root);
  }
});

test('update: an unchanged tree is a no-op that keeps the deed byte-identical', () => {
  const root = tempDir('update-noop');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);
    const bytes = fs.readFileSync(path.join(project, INIT_RECORD), 'utf8');

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^init: 0 written, \d+ unchanged, 0 retired /m);
    assert.equal(fs.readFileSync(path.join(project, INIT_RECORD), 'utf8'), bytes);
  } finally {
    cleanup(root);
  }
});
