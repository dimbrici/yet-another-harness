// A8: `init` writes nothing into any extensions root (R8, Gate 1 boundary).
//
// Extensions stay machine-home-scoped. Repo mode must not create, modify, or remove
// anything under `<project>/.pi/`, and must leave the machine home's own extensions
// root alone too.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  cleanup,
  cliEnv,
  hashTree,
  makeFrameworkRepo,
  makeRepoProject,
  repoArgs,
  runCli,
  tempDir,
} from './fixture.ts';

test('extensions: init writes nothing into the project or home extensions roots', () => {
  const root = tempDir('extensions-boundary');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    const home = path.join(root, 'home');
    const projectExtensions = path.join(project, '.pi');
    const homeExtensions = path.join(home, '.pi/agent/extensions');
    // Pre-existing content on both sides, so "unchanged" is a real comparison.
    fs.mkdirSync(path.join(projectExtensions, 'extensions'), { recursive: true });
    fs.writeFileSync(path.join(projectExtensions, 'extensions', 'local.ts'), 'export {};\n');
    fs.mkdirSync(homeExtensions, { recursive: true });
    fs.writeFileSync(path.join(homeExtensions, 'global.ts'), 'export {};\n');

    const beforeProject = hashTree(projectExtensions);
    const beforeHome = hashTree(homeExtensions);

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(home));
    assert.equal(run.code, 0, run.stdout);

    assert.deepEqual(hashTree(projectExtensions), beforeProject, 'the project extensions root is untouched');
    assert.deepEqual(hashTree(homeExtensions), beforeHome, 'the home extensions root is untouched');
    assert.equal(
      fs.readdirSync(path.join(project, '.planning/orch')).includes('extensions'),
      false,
      'no extensions root is created inside .planning/orch',
    );
  } finally {
    cleanup(root);
  }
});

test('extensions: init refuses a payload path under .pi/ rather than writing it', () => {
  const root = tempDir('extensions-refuse');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));

    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.equal(fs.existsSync(path.join(project, '.pi')), false, 'no .pi/ tree appears');
  } finally {
    cleanup(root);
  }
});
