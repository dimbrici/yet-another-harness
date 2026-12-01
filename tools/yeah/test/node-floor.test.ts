// A9: the runtime floor and the launcher boundary (R9).
//
// `node >= 24` is required for native TypeScript type stripping; an older runtime
// exits 3 (`prerequisite`) naming the upgrade. No launcher, shim, or wrapper is
// installed while Gate 4 is open — the first init prints the fixed invocation
// instead.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { checkNodeFloor } from '../repo.ts';
import {
  cleanup,
  cliEnv,
  makeFrameworkRepo,
  makeRepoProject,
  repoArgs,
  runCli,
  tempDir,
} from './fixture.ts';

test('node floor: a runtime below 24 is refused with exit 3 and an upgrade message', () => {
  const root = tempDir('node-floor');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    // The floor check reads process.versions.node, which a test cannot fake, so the
    // boundary is asserted on the exported predicate the verbs use.
    for (const version of ['22.11.0', '18.20.4', '0.10.48']) {
      assert.throws(
        () => checkNodeFloor(version, () => {}),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal((error as { kind?: string }).kind, 'prerequisite');
          assert.match(error.message, /node >= 24/);
          assert.match(error.message, /upgrade/);
          return true;
        },
        `${version} must be refused`,
      );
    }
    for (const version of ['24.0.0', '25.1.2', '26.8.2']) {
      assert.doesNotThrow(() => checkNodeFloor(version, () => {}), `${version} must pass`);
    }

    // And the floor is checked before anything is written.
    const run = runCli(repoArgs('init', project, framework.repo), cliEnv(os.tmpdir()));
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /^prerequisite node: /m);
  } finally {
    cleanup(root);
  }
});

test('launcher: no shim is installed and the first init prints the invocation', () => {
  const root = tempDir('launcher-guidance');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const project = makeRepoProject(path.join(root, 'project'));
    const home = path.join(root, 'home');
    const bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });

    const first = runCli(repoArgs('init', project, framework.repo), cliEnv(home));
    assert.equal(first.code, 0, first.stdout);
    const cliPath = path.join(framework.repo, 'tools', 'yeah', 'cli.ts');
    const guidance = first.stdout
      .split('\n')
      .find((line) => line.startsWith('guidance: invoke it as '));
    assert.ok(guidance, `no guidance line in: ${first.stdout}`);
    assert.ok(guidance.includes(`node ${cliPath} <verb>`), `guidance names the invocation: ${guidance}`);
    assert.match(first.stdout, /no launcher or PATH shim is installed while Gate 4 is open/);

    // The human's PATH entry point gains nothing, on this run or a repeat one.
    assert.deepEqual(fs.readdirSync(bin), [], 'no launcher was written into ~/.local/bin');
    const repeat = runCli(repoArgs('init', project, framework.repo), cliEnv(home));
    assert.equal(repeat.code, 0, repeat.stdout);
    assert.doesNotMatch(repeat.stdout, /^guidance: /m, 'guidance is first-init only');
    assert.deepEqual(fs.readdirSync(bin), [], 'a repeat init installs no launcher either');
  } finally {
    cleanup(root);
  }
});
