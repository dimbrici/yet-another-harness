// Package-root resolution, the framework default, the remote default and the
// version line, for both layouts the CLI runs from: the git checkout (where
// REPO_ROOT is the package root) and the published package (where the bundled
// dist/yeah.js sits next to the package.json naming @dimbrici/yeah). The published
// layout is simulated with plain directories so no build is needed.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { defaultFramework, defaultRemote, packageRoot, parseArgs } from '../cli.ts';
import { REPO_ROOT, cleanup, cliEnv, git, runCli, tempDir } from './fixture.ts';

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

test('packageRoot walks up to the package.json naming the package, skipping others', () => {
  const root = tempDir('package-root');
  try {
    const pkg = path.join(root, 'pkg');
    writeJson(path.join(pkg, 'package.json'), { name: '@dimbrici/yeah', version: '9.9.9' });
    writeJson(path.join(pkg, 'tools', 'yeah', 'package.json'), { private: true });
    fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(pkg, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'tools', 'package.json'), '{not json');

    assert.equal(packageRoot(path.join(pkg, 'tools', 'yeah')), pkg);
    assert.equal(packageRoot(path.join(pkg, 'dist')), pkg);
  } finally {
    cleanup(root);
  }
});

test('packageRoot throws an internal error when no package.json names the package', () => {
  const dir = tempDir('no-package');
  try {
    assert.throws(() => packageRoot(dir), { kind: 'internal' });
  } finally {
    cleanup(dir);
  }
});

test('packageRoot() with no arguments from the checkout returns the repository root', () => {
  assert.equal(packageRoot(), REPO_ROOT);
});

test('defaultFramework honours a non-empty YEAH_FRAMEWORK and otherwise uses the package root', () => {
  assert.equal(defaultFramework({ YEAH_FRAMEWORK: '/x/y' }), '/x/y');
  assert.equal(defaultFramework({ YEAH_FRAMEWORK: '' }), REPO_ROOT);
  assert.equal(defaultFramework({}), REPO_ROOT);
});

test('parseArgs: --framework beats YEAH_FRAMEWORK, which beats the package root', () => {
  const saved = process.env.YEAH_FRAMEWORK;
  process.env.YEAH_FRAMEWORK = '/from-env';
  try {
    assert.equal(parseArgs(['init', '--framework', '/explicit']).frameworkRepo, '/explicit');
    assert.equal(parseArgs(['init']).frameworkRepo, '/from-env');
  } finally {
    if (saved === undefined) delete process.env.YEAH_FRAMEWORK;
    else process.env.YEAH_FRAMEWORK = saved;
  }
});

test('defaultRemote: a non-git package uses the repository field (object form)', () => {
  const dir = tempDir('remote-object');
  try {
    writeJson(path.join(dir, 'package.json'), {
      name: '@dimbrici/yeah',
      repository: { type: 'git', url: 'git+https://example.com/a/b.git' },
    });
    const found = defaultRemote(dir);
    assert.ok(found !== null);
    assert.equal(found.url, 'https://example.com/a/b.git');
    assert.ok(found.source.includes('repository'), found.source);
  } finally {
    cleanup(dir);
  }
});

test('defaultRemote: a non-git package uses the repository field (string form)', () => {
  const dir = tempDir('remote-string');
  try {
    writeJson(path.join(dir, 'package.json'), {
      name: '@dimbrici/yeah',
      repository: 'https://example.com/c.git',
    });
    assert.equal(defaultRemote(dir)?.url, 'https://example.com/c.git');
  } finally {
    cleanup(dir);
  }
});

test('defaultRemote: a git checkout without an origin returns null, not the repository field', () => {
  const dir = tempDir('remote-checkout');
  try {
    writeJson(path.join(dir, 'package.json'), {
      name: '@dimbrici/yeah',
      repository: { type: 'git', url: 'git+https://example.com/a/b.git' },
    });
    git(['init', '--quiet', '--initial-branch=main'], dir);
    assert.equal(defaultRemote(dir), null);
  } finally {
    cleanup(dir);
  }
});

test('defaultRemote: a git checkout with an origin uses that origin', () => {
  const dir = tempDir('remote-origin');
  try {
    writeJson(path.join(dir, 'package.json'), {
      name: '@dimbrici/yeah',
      repository: { type: 'git', url: 'git+https://example.com/a/b.git' },
    });
    git(['init', '--quiet', '--initial-branch=main'], dir);
    git(['remote', 'add', 'origin', 'https://example.com/origin.git'], dir);
    const found = defaultRemote(dir);
    assert.ok(found !== null);
    assert.equal(found.url, 'https://example.com/origin.git');
    assert.ok(found.source.startsWith('origin of '), found.source);
  } finally {
    cleanup(dir);
  }
});

test('defaultRemote: a non-git package without a repository field returns null', () => {
  const dir = tempDir('remote-none');
  try {
    writeJson(path.join(dir, 'package.json'), { name: '@dimbrici/yeah', version: '1.0.0' });
    assert.equal(defaultRemote(dir), null);
  } finally {
    cleanup(dir);
  }
});

test('--version prints the package version and the short sha, for --version and -V', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };
  const expected = new RegExp(`^${pkg.version.replaceAll('.', '\\.')} \\([0-9a-f]{7,40}\\)\\n$`);
  const home = tempDir('version-home');
  try {
    for (const flag of ['--version', '-V']) {
      const result = runCli([flag], cliEnv(home));
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, expected);
    }
  } finally {
    cleanup(home);
  }
});

test('--help still exits 0 and prints usage', () => {
  const home = tempDir('help-home');
  try {
    const result = runCli(['--help'], cliEnv(home));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^yeah — /);
    assert.match(result.stdout, /usage:/);
  } finally {
    cleanup(home);
  }
});
