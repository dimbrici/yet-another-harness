// A11: the global `yeah` bundle (R9).
//
// `install-global.ts` cuts a self-sufficient directory: the tool modules, the
// framework payload it installs, a bundle-root `package.json` declaring the `bin`
// that `npm install -g` links, a bash `bin/yeah` launcher, and `.yeah-framework.json`
// naming the cut commit. Repo mode then works from that directory with no git history
// and no git binary, which is the point of the installed form.
//
// Everything is offline and lives under os.tmpdir().

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { FRAMEWORK_MARKER, installGlobal } from '../install-global.ts';
import {
  REPO_ROOT,
  cleanup,
  cliEnv,
  hashTree,
  isExecutableFile,
  makeFrameworkRepo,
  makeRepoProject,
  readInitRecordFile,
  tempDir,
  writeFrameworkFile,
} from './fixture.ts';

const TOOL_DIR = path.join(REPO_ROOT, 'tools', 'yeah');

type RunOutput = { code: number; stdout: string; stderr: string };

const BASH = '/bin/bash';

// The launcher is a bash script that uses only `readlink` and `dirname` besides its
// own node, so a PATH built from these links exercises the installed form while
// keeping `git` and `tar` unreachable. Their absence is what makes the assertions
// below mean anything.
function launcherPath(root: string): string {
  const bin = path.join(root, 'launcher-bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ['node', 'readlink', 'dirname']) {
    const found = name === 'node' ? process.execPath : whichSync(name);
    assert.notEqual(found, null, `${name} is needed to run the launcher under test`);
    fs.symlinkSync(found as string, path.join(bin, name));
  }
  return bin;
}

function whichSync(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep looking: an unreadable entry just does not hold the command.
    }
  }
  return null;
}

function runNode(entry: string, args: string[], env: Record<string, string>): RunOutput {
  const result = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8' });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runLauncher(bundle: string, args: string[], env: Record<string, string>): RunOutput {
  const result = spawnSync(BASH, [path.join(bundle, 'bin', 'yeah'), ...args], {
    env,
    encoding: 'utf8',
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

// `npm install -g` does not copy the launcher: it links the global bin directory to
// `bin/yeah`. Running through such a link is what the launcher's own `readlink -f`
// has to survive.
function runLinked(launcherLink: string, args: string[], env: Record<string, string>): RunOutput {
  const result = spawnSync(BASH, [launcherLink, ...args], { env, encoding: 'utf8' });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('bundle: layout, marker, and the bin that npm links', () => {
  const root = tempDir('install-global-layout');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const bundle = path.join(root, 'bundle');

    // A dry run reports the same summary and writes nothing.
    const dryRun = installGlobal({ sourceRepo: framework.repo, destDir: bundle, dryRun: true });
    assert.ok(dryRun.files > 0, 'the dry run counts the payload');
    assert.ok(!fs.existsSync(bundle), 'a dry run creates no bundle');

    const outcome = installGlobal({ sourceRepo: framework.repo, destDir: bundle });
    assert.equal(outcome.sha, framework.sha(), 'the packager cuts the checked-out HEAD');

    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'package.json'), 'utf8')) as {
      type?: string;
      bin?: Record<string, string>;
    };
    assert.deepEqual(manifest.bin, { yeah: 'bin/yeah' }, 'the bundle root declares the bin npm links');
    assert.equal(manifest.type, 'module', 'type: module reaches the .ts entry point');

    const launcher = path.join(bundle, 'bin', 'yeah');
    assert.ok(isExecutableFile(launcher), 'bin/yeah is executable');
    assert.match(fs.readFileSync(launcher, 'utf8'), /^#!\/usr\/bin\/env bash/, 'bin/yeah is a bash script');

    // The tool travels with the bundle, minus the packager itself: a copy of it
    // would have nothing to cut from.
    const modules = fs.readdirSync(path.join(bundle, 'yeah')).filter((name) => name.endsWith('.ts'));
    const expected = fs
      .readdirSync(TOOL_DIR)
      .filter((name) => name.endsWith('.ts') && name !== 'install-global.ts');
    assert.deepEqual(modules.sort(), expected.sort(), 'every tool module except the packager is copied');

    const marker = JSON.parse(fs.readFileSync(path.join(bundle, FRAMEWORK_MARKER), 'utf8')) as {
      sha?: string;
    };
    assert.equal(marker.sha, framework.sha(), 'the marker names the commit the bundle was cut from');
    assert.ok(
      fs.existsSync(path.join(bundle, 'framework', 'framework', 'agents')),
      'the payload sits at the framework/ root the launcher passes as --framework',
    );
  } finally {
    cleanup(root);
  }
});

test('bundle: repo mode init and check run with no git history and no git binary', () => {
  const root = tempDir('install-global-repo-mode');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const bundle = path.join(root, 'bundle');
    installGlobal({ sourceRepo: framework.repo, destDir: bundle });
    assert.ok(!fs.existsSync(path.join(bundle, '.git')), 'the bundle is a plain directory');

    const bin = launcherPath(root);
    const env = cliEnv(path.join(root, 'home'), { PATH: bin });
    const gitProbe = spawnSync('git', ['--version'], { env, encoding: 'utf8' });
    assert.notEqual(gitProbe.status, 0, 'git is really unreachable for these runs');

    const project = makeRepoProject(path.join(root, 'project'));
    const args = ['--project', project, '--framework', path.join(bundle, 'framework')];

    const init = runLauncher(bundle, ['init', ...args], env);
    assert.equal(init.code, 0, `init failed:\n${init.stdout}\n${init.stderr}`);
    const record = readInitRecordFile(project) as { sha?: string };
    assert.equal(record.sha, framework.sha(), 'the installed record carries the cut commit');
    assert.match(
      init.stdout,
      /guidance: invoke it as `yeah <verb>`/,
      'the first init names the installed launcher',
    );
    assert.doesNotMatch(init.stdout, /no launcher|Gate 4/, 'it no longer denies the launcher exists');

    const check = runLauncher(bundle, ['check', ...args], env);
    assert.equal(check.code, 0, `check failed:\n${check.stdout}\n${check.stderr}`);
    assert.match(check.stdout, /^check: pass /m, 'check verifies the installed tree');

    const linkedBin = path.join(root, 'global-bin');
    fs.mkdirSync(linkedBin, { recursive: true });
    const link = path.join(linkedBin, 'yeah');
    fs.symlinkSync(path.join(bundle, 'bin', 'yeah'), link);
    const linked = runLinked(link, ['check', ...args], {
      ...env,
      PATH: `${linkedBin}${path.delimiter}${bin}`,
    });
    assert.equal(linked.code, 0, `the linked form failed:\n${linked.stdout}\n${linked.stderr}`);
    assert.match(linked.stdout, /^check: pass /m, 'the launcher finds its bundle through a global bin symlink');
  } finally {
    cleanup(root);
  }
});

test('bundle: installed and git roots install the same payload', () => {
  const root = tempDir('install-global-parity');
  try {
    const framework = makeFrameworkRepo(path.join(root, 'framework'));
    const earlier = framework.sha();
    writeFrameworkFile(framework.repo, 'framework/workflows/later.md', '# later\n');
    const cut = framework.commit('a later commit, so the cut sha is not the first one');
    assert.notEqual(cut, earlier, 'the fixture really has two commits');
    const bundle = path.join(root, 'bundle');
    installGlobal({ sourceRepo: framework.repo, destDir: bundle });

    const env = cliEnv(path.join(root, 'home'));
    const installFrom = (label: string, frameworkRoot: string): Map<string, string> => {
      const project = makeRepoProject(path.join(root, label));
      const run = runNode(
        path.join(bundle, 'yeah', 'cli.ts'),
        ['init', '--project', project, '--framework', frameworkRoot],
        env,
      );
      assert.equal(run.code, 0, `${label} init failed:\n${run.stdout}\n${run.stderr}`);
      assert.equal((readInitRecordFile(project) as { sha?: string }).sha, cut, `${label} resolves the cut sha`);
      // The record carries the time of its own run, so only the payload is compared
      // byte-for-byte; the two records are checked for agreement separately.
      const tree = hashTree(path.join(project, '.planning', 'orch'));
      tree.delete('init-record.json');
      return tree;
    };

    const fromBundle = installFrom('from-bundle', path.join(bundle, 'framework'));
    const fromGit = installFrom('from-git', framework.repo);

    // Payload paths come from the owned table, not from whatever sits on disk, so a
    // marker that lands inside the payload root can neither shift the payload nor
    // reach the record. That is what makes installed and git roots comparable.
    const strayRoot = path.join(root, 'stray-marker');
    fs.cpSync(path.join(bundle, 'framework'), strayRoot, { recursive: true });
    fs.copyFileSync(path.join(bundle, FRAMEWORK_MARKER), path.join(strayRoot, FRAMEWORK_MARKER));
    const fromStray = installFrom('from-stray', strayRoot);

    for (const [label, tree] of [['bundle', fromBundle], ['stray', fromStray]] as const) {
      for (const rel of tree.keys()) {
        assert.ok(!rel.endsWith(FRAMEWORK_MARKER), `${label}: the marker never becomes a payload path (${rel})`);
      }
    }
    assert.ok(fromGit.size > 0, 'the comparison is not vacuous');
    assert.deepEqual(fromBundle, fromGit, 'bundle and git roots install byte-identical payloads');
    assert.deepEqual(fromStray, fromGit, 'a marker inside the payload root changes nothing');
    assert.deepEqual(
      (readInitRecordFile(path.join(root, 'from-bundle', 'consumer')) as { installedPaths?: string[] })
        .installedPaths,
      (readInitRecordFile(path.join(root, 'from-git', 'consumer')) as { installedPaths?: string[] })
        .installedPaths,
      'both roots record the same owned paths',
    );

    // The marker substitutes for git history; it does not make every ref resolve.
    const stranger = makeRepoProject(path.join(root, 'stranger'));
    const miss = runNode(
      path.join(bundle, 'yeah', 'cli.ts'),
      ['init', '--project', stranger, '--framework', path.join(bundle, 'framework'), '--ref', earlier],
      env,
    );
    assert.notEqual(miss.code, 0, 'a concrete sha the bundle was not cut from is refused');
    assert.match(miss.stdout, /does not resolve/, 'the refusal names the commit it could not resolve');
    assert.ok(!fs.existsSync(path.join(stranger, '.planning')), 'a refused init writes nothing');
  } finally {
    cleanup(root);
  }
});
