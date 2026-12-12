// A5: an unrecorded path collision inside `.planning/orch/` stops before writing
// with `exit 5` (`foreign`) unless `--overwrite` (R5).

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { EXIT_CODES } from '../util.ts';
import {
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

// A path the framework does not ship yet, so the repository can author it by hand
// and the record never claims it; upstream then adds that same path.
const COLLIDING = '.planning/orch/skills/make-plan/handwritten.md';

// A valid deed, then upstream adds a file the repository already authored by hand
// under a declared subpath. The record never claimed it, so it is foreign.
function collision(name: string): { project: string; framework: ReturnType<typeof makeFrameworkRepo> } {
  const root = tempDir(`foreign-${name}`);
  const framework = makeFrameworkRepo(path.join(root, 'framework'));
  const project = makeRepoProject(path.join(root, 'project'));
  assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);

  fs.writeFileSync(path.join(project, COLLIDING), '# repo-authored\n');
  writeFrameworkFile(framework.repo, 'framework/skills/make-plan/handwritten.md', '# framework version\n');
  framework.commit('upstream adds a path the repo authored');
  return { project, framework };
}

test('foreign: a colliding unrecorded path stops before writing, exit 5', () => {
  const { project, framework } = collision('stop');
  try {
    const before = hashTree(project);
    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));

    assert.equal(run.code, EXIT_CODES.foreign, run.stdout);
    assert.match(run.stdout, /^collision \(unrecorded\): \.planning\/orch\/skills\/make-plan\/handwritten\.md$/m);
    assert.match(run.stdout, /^error \(foreign\): 1 unrecorded path\(s\) under \.planning\/orch would be overwritten: /m);
    assert.match(run.stdout, /rerun with --overwrite to authorize$/m);
    assert.deepEqual(hashTree(project), before, 'nothing was written');
    assert.equal(fs.readFileSync(path.join(project, COLLIDING), 'utf8'), '# repo-authored\n');
  } finally {
    cleanup(path.dirname(project));
  }
});

test('foreign: --overwrite authorizes the overwrite and the run completes', () => {
  const { project, framework } = collision('overwrite');
  try {
    const run = runCli(repoArgs('init', project, framework.repo, ['--overwrite']), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^collision \(unrecorded\): \.planning\/orch\/skills\/make-plan\/handwritten\.md$/m);
    assert.match(run.stdout, /^init: 1 written, \d+ unchanged, 0 retired /m);
    assert.equal(fs.readFileSync(path.join(project, COLLIDING), 'utf8'), '# framework version\n');
  } finally {
    cleanup(path.dirname(project));
  }
});

test('foreign: a record-owned path is never a collision, it is simply overwritten', () => {
  const root = tempDir('foreign-owned');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    assert.equal(runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir())).code, 0);

    // R5: a path the record owns is framework-owned, so a local edit is simply
    // overwritten — no collision, no flag needed.
    const owned = '.planning/orch/skills/make-plan/SKILL.md';
    fs.writeFileSync(path.join(project, owned), '# local edit\n');
    writeFrameworkFile(framework.repo, 'framework/skills/make-plan/SKILL.md', '# framework v2\n');
    framework.commit('upstream edit');

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.doesNotMatch(run.stdout, /collision \(unrecorded\)/);
    assert.equal(fs.readFileSync(path.join(project, owned), 'utf8'), '# framework v2\n');
  } finally {
    cleanup(root);
  }
});
