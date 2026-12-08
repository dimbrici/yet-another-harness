import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const guard = fileURLToPath(new URL('../../tools/check-commit-message.sh', import.meta.url));
const robot = '\u{1F916}';
const vendorAddress = ['noreply', 'anthropic.com'].join('@');
const agentAddress = ['qp011', 'example.invalid'].join('@');

function runGuard(args, input) {
  return spawnSync(guard, args, { input, encoding: 'utf8' });
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkMessage(text) {
  return withTempDir('t281-message-', (dir) => {
    const file = join(dir, 'message');
    writeFileSync(file, text);
    return runGuard([file]);
  });
}

function git(dir, ...args) {
  return spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir },
  });
}

function initRepo(dir) {
  assert.equal(git(dir, 'init', '-q').status, 0);
  assert.equal(git(dir, 'config', 'user.name', 'Test Human').status, 0);
  assert.equal(git(dir, 'config', 'user.email', 'test@example.com').status, 0);
  assert.equal(git(dir, 'config', 'commit.gpgsign', 'false').status, 0);
}

function installHook(dir) {
  const hook = join(dir, '.git', 'hooks', 'commit-msg');
  copyFileSync(guard, hook);
  chmodSync(hook, 0o755);
}

function commitFile(dir, content, message, ...options) {
  writeFileSync(join(dir, 'file.txt'), content);
  assert.equal(git(dir, 'add', 'file.txt').status, 0);
  return git(dir, 'commit', ...options, '-m', message);
}

test('rejects co-author trailers in every casing and for any name', () => {
  const trailers = [
    `Co-Authored-By: Claude Opus 5.5 <${vendorAddress}>`,
    'Co-authored-by: someone <someone@example.com>',
    'CO-AUTHORED-BY: Someone Else <someone@example.com>',
    `Co-Authored-By: qp011 executor <${agentAddress}>`,
  ];

  for (const trailer of trailers) {
    const result = checkMessage(`feat: keep the change\n\n${trailer}\n`);
    assert.equal(result.status, 1, `expected rejection for ${trailer}`);
    assert.ok(result.stderr.includes(trailer), `offending line missing: ${result.stderr}`);
  }
});

test('accepts review and sign-off trailers from humans', () => {
  const messages = [
    'feat: keep the change\n\nReviewed-by: A Reviewer <a@example.com>\n',
    'feat: keep the change\n\nSigned-off-by: A Human <a@example.com>\n',
  ];

  for (const message of messages) {
    const result = checkMessage(message);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('accepts the plain English word author', () => {
  const result = checkMessage('docs: explain the author field\n\nEvery author gets a byline.\n');
  assert.equal(result.status, 0, result.stderr);
});

test('accepts cursor as a UI word and codex as a file rename', () => {
  const result = checkMessage(
    'fix: rename codex.md\n\nPut the cursor in the name field and rename codex.md.\n',
  );
  assert.equal(result.status, 0, result.stderr);
});

test('rejects other AI credit lines and signatures', () => {
  const messages = [
    'feat: keep the change\n\nGenerated with Claude Code\n',
    `feat: keep the change\n\nSigned-off-by: Bot <${vendorAddress}>\n`,
    'feat: keep the change\n\nclaude-session: 2026-01-01\n',
    `feat: keep the change\n\n${robot}\n`,
  ];

  for (const message of messages) {
    const result = checkMessage(message);
    assert.equal(result.status, 1, message);
  }
});

test('a real commit with the trailer fails, a clean commit succeeds', () => {
  withTempDir('t281-hook-', (dir) => {
    initRepo(dir);
    installHook(dir);

    const clean = commitFile(dir, 'one\n', 'feat: add a file');
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(git(dir, 'rev-list', '--count', 'HEAD').stdout.trim(), '1');

    const trailer = 'Co-Authored-By: Someone <someone@example.com>';
    const dirty = commitFile(dir, 'two\n', `feat: change the file\n\n${trailer}`);
    assert.equal(dirty.status, 1, 'the hook must refuse the commit');
    assert.ok(dirty.stderr.includes(trailer));
    assert.equal(git(dir, 'rev-list', '--count', 'HEAD').stdout.trim(), '1');

    const bypass = git(
      dir,
      'commit',
      '--no-verify',
      '-m',
      `feat: change the file\n\n${trailer}`,
    );
    assert.equal(bypass.status, 0, bypass.stderr);
    assert.equal(git(dir, 'rev-list', '--count', 'HEAD').stdout.trim(), '2');
  });
});

test('--range flags only the commit that carries a trailer and prints the count', () => {
  withTempDir('t281-range-', (dir) => {
    initRepo(dir);

    assert.equal(commitFile(dir, 'one\n', 'feat: add a file').status, 0);
    const trailer = 'Co-Authored-By: Someone <someone@example.com>';
    assert.equal(commitFile(dir, 'two\n', `feat: change a file\n\n${trailer}`).status, 0);
    const flaggedShort = git(dir, 'rev-parse', '--short=7', 'HEAD').stdout.trim();
    assert.equal(commitFile(dir, 'three\n', 'feat: add another file').status, 0);

    const result = spawnSync(guard, ['--range', 'HEAD'], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /examined 3 commit messages, flagged 1/);
    assert.ok(result.stderr.includes(`${flaggedShort} feat: change a file`));

    const clean = spawnSync(guard, ['--range', 'HEAD~2'], { cwd: dir, encoding: 'utf8' });
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stderr, /examined 1 commit messages, flagged 0/);
  });
});

test('--text rejects a trailer-bearing pull request title', () => {
  const result = runGuard(['--text', 'feat: add a thing Co-Authored-By: Bot <bot@example.com>']);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('Co-Authored-By: Bot <bot@example.com>'));
});

test('--text accepts a clean pull request title and body', () => {
  const title = runGuard(['--text', 'feat: add a commit message guard']);
  assert.equal(title.status, 0, title.stderr);

  const body = runGuard(['--text', 'This guard refuses co-author trailer lines.']);
  assert.equal(body.status, 0, body.stderr);
});
