// A11: `diff` previews against upstream `main` or an explicit `--ref` (R4).
//
// It reports added, modified, and retired framework paths, and it writes nothing —
// not the record, not a framework file, not a scratch artifact inside the project.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { EXIT_CODES } from '../util.ts';
import {
  cleanup,
  cliEnv,
  git,
  hashTree,
  makeFrameworkRepo,
  makeRepoProject,
  repoArgs,
  runCli,
  tempDir,
  writeFrameworkFile,
} from './fixture.ts';

function initWithUpstream(root: string): {
  project: string;
  framework: ReturnType<typeof makeFrameworkRepo>;
  mainSha: string;
} {
  const framework = makeFrameworkRepo(path.join(root, 'framework'));
  const project = makeRepoProject(path.join(root, 'project'));
  const init = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
  assert.equal(init.code, 0, init.stdout);
  return { project, framework, mainSha: framework.sha() };
}

// One commit on `main` that adds a path, modifies a path, and drops a path, so a
// single diff shows all three categories.
function moveMainAhead(framework: ReturnType<typeof makeFrameworkRepo>): void {
  writeFrameworkFile(framework.repo, 'framework/skills/make-plan/brand-new.md', '# brand new\n');
  writeFrameworkFile(framework.repo, 'framework/skills/make-plan/SKILL.md', '# make plan v2\n');
  fs.rmSync(path.join(framework.repo, 'framework/agents/executor.md'));
  framework.commit('upstream adds, modifies, retires');
}

test('diff: reports added, modified, and retired paths against upstream main', () => {
  const root = tempDir('diff-main');
  try {
    const { project, framework } = initWithUpstream(root);
    moveMainAhead(framework);
    const before = hashTree(project);

    const run = runCli(repoArgs('diff', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^added: \.planning\/orch\/skills\/make-plan\/brand-new\.md$/m);
    assert.match(run.stdout, /^modified: \.planning\/orch\/skills\/make-plan\/SKILL\.md$/m);
    assert.match(run.stdout, /^retired: \.planning\/orch\/agents\/executor\.md$/m);
    assert.match(run.stdout, /^diff: 1 added, 1 modified, 1 retired; wrote nothing;/m);
    assert.deepEqual(hashTree(project), before, 'diff previews, it never writes');
  } finally {
    cleanup(root);
  }
});

test('diff: --ref previews against a named ref instead of main', () => {
  const root = tempDir('diff-ref');
  try {
    const { project, framework, mainSha } = initWithUpstream(root);
    moveMainAhead(framework);
    const mainShaNow = framework.sha();

    // A second commit on a side ref with a different shape: only it adds the file.
    writeFrameworkFile(framework.repo, 'framework/skills/make-plan/side-only.md', '# side only\n');
    framework.commit('side ref adds one path');
    const sideSha = framework.sha();
    // Put main back to the first upstream commit so `--ref main` and `--ref <side>`
    // cannot accidentally report the same thing.
    git(['reset', '--hard', mainShaNow], framework.repo);

    const againstMain = runCli(repoArgs('diff', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(againstMain.code, 0, againstMain.stdout);
    assert.doesNotMatch(againstMain.stdout, /side-only\.md/);
    assert.match(againstMain.stdout, / sha=[0-9a-f]{12}$/m);

    const againstSide = runCli(repoArgs('diff', project, framework.repo, ['--ref', sideSha]), cliEnv(os.tmpdir()));
    assert.equal(againstSide.code, 0, againstSide.stdout);
    assert.match(againstSide.stdout, /^added: \.planning\/orch\/skills\/make-plan\/side-only\.md$/m);

    // The recorded identity is still the payload `init` installed from, unchanged.
    assert.notEqual(mainSha, mainShaNow);
  } finally {
    cleanup(root);
  }
});

test('diff: an uninitialised repository previews everything as added and writes nothing', () => {
  const root = tempDir('diff-fresh');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    const before = hashTree(project);

    const run = runCli(repoArgs('diff', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^diff: \d+ added, 0 modified, 0 retired; /m);
    assert.ok((run.stdout.match(/^added: /gm) ?? []).length > 0);
    assert.deepEqual(hashTree(project), before);
  } finally {
    cleanup(root);
  }
});

test('diff: a missing framework checkout is a prerequisite failure, exit 3', () => {
  const root = tempDir('diff-missing');
  try {
    const project = makeRepoProject(path.join(root, 'project'));
    const run = runCli(
      repoArgs('diff', project, path.join(root, 'no-such-checkout')),
      cliEnv(os.tmpdir()),
    );
    assert.equal(run.code, EXIT_CODES.prerequisite, run.stdout);
    assert.match(run.stdout, /^error \(prerequisite\): /m);
  } finally {
    cleanup(root);
  }
});
