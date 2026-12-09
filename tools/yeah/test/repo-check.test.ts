// A10: repo `check` compares local files against the recorded commit (R4).
//
// A match exits 0 even when upstream `main` has moved ahead — that is `diff`'s
// job — and local file drift exits 4 (`drift`).
//
// Dispatch note: repo `check` is selected by the absence of `--identity`, which is
// the flag machine-home `check` requires. The two verbs therefore never overlap.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { EXIT_CODES } from '../util.ts';
import {
  ROUTING_FILE,
  cleanup,
  cliEnv,
  hashTree,
  makeFrameworkRepo,
  makeRepoProject,
  repoArgs,
  runCli,
  tempDir,
  writeFrameworkFile,
} from './fixture.ts';

function initProject(root: string): { project: string; framework: ReturnType<typeof makeFrameworkRepo> } {
  const framework = makeFrameworkRepo(path.join(root, 'framework'));
  const project = makeRepoProject(path.join(root, 'project'));
  const init = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
  assert.equal(init.code, 0, init.stdout);
  return { project, framework };
}

// The repo checks should never be affected by a machine home: the CLI is handed a
// throw-away one, and repo mode must not read it.
function repoHome(root: string): string {
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  return home;
}

test('check: a clean repository passes, and upstream moving ahead does not fail it', () => {
  const root = tempDir('repo-check-pass');
  try {
    const { project, framework } = initProject(root);
    const home = repoHome(root);

    const pass = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(pass.code, 0, pass.stdout);
    assert.match(pass.stdout, /^check: pass /m);
    assert.match(pass.stdout, /exit=0$/m);

    // Upstream gains a file and rewrites another: check still passes.
    writeFrameworkFile(framework.repo, 'framework/skills/make-plan/SKILL.md', '# make plan v2\n');
    writeFrameworkFile(framework.repo, 'framework/skills/make-plan/later.md', '# later\n');
    framework.commit('upstream moves ahead');

    const after = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(after.code, 0, after.stdout);
    assert.match(after.stdout, /^check: pass /m);
  } finally {
    cleanup(root);
  }
});

test('check: a locally edited framework file fails with exit 4 and writes nothing', () => {
  const root = tempDir('repo-check-drift');
  try {
    const { project, framework } = initProject(root);
    const home = repoHome(root);
    const edited = path.join(project, '.planning/orch/agents/executor.md');
    fs.writeFileSync(edited, '# executor, locally edited\n');
    const before = hashTree(project);

    const run = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(run.code, EXIT_CODES.drift, run.stdout);
    assert.match(run.stdout, /^modified: \.planning\/orch\/agents\/executor\.md$/m);
    assert.match(run.stdout, /^check: fail /m);
    assert.deepEqual(hashTree(project), before, 'check never writes');
  } finally {
    cleanup(root);
  }
});

test('check: a missing claimed file and a missing record each fail with exit 4', () => {
  const root = tempDir('repo-check-absent');
  try {
    const { project, framework } = initProject(root);
    const home = repoHome(root);
    fs.rmSync(path.join(project, '.planning/orch/skills/make-plan/SKILL.md'));

    const missingFile = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(missingFile.code, EXIT_CODES.drift, missingFile.stdout);
    assert.match(missingFile.stdout, /^missing: \.planning\/orch\/skills\/make-plan\/SKILL\.md$/m);

    fs.rmSync(path.join(project, '.planning/orch/init-record.json'));
    const noRecord = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(noRecord.code, EXIT_CODES.drift, noRecord.stdout);
    assert.match(noRecord.stdout, /is absent; run yeah init /);
  } finally {
    cleanup(root);
  }
});

test('check: the seed is space-owned, so editing it is not local drift', () => {
  const root = tempDir('repo-check-seed');
  try {
    const { project, framework } = initProject(root);
    const home = repoHome(root);
    // Still a structurally valid routing document, so R7 reports nothing either.
    fs.writeFileSync(
      path.join(project, ROUTING_FILE),
      'planning:\n  provider: human\nimplementation:\n  provider: human\n',
    );

    const run = runCli(repoArgs('check', project, framework.repo), cliEnv(home));
    assert.equal(run.code, 0, run.stdout);
  } finally {
    cleanup(root);
  }
});
