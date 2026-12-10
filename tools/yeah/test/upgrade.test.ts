// Tests for `yeah upgrade`: version parsing, release URL derivation, SemVer
// comparison, install layout detection, redirect resolution, planning, and
// end-to-end upgrade orchestration.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { parseArgs } from '../cli.ts';
import {
  compareSemver,
  detectInstallLayout,
  parseReleaseBaseUrl,
  parseTargetVersion,
  planUpgrade,
  resolveLatestRelease,
  runUpgrade,
  tarballUrlFor,
  type FetchLike,
  type RunNpm,
} from '../upgrade.ts';
import { EXIT_CODES, YeahError, type RunResult } from '../util.ts';
import { cleanup, cliEnv, runCli, tempDir } from './fixture.ts';

function assertYeahError(fn: () => unknown, kind: string, pattern: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof YeahError, `expected YeahError, got ${String(error)}`);
    assert.equal(error.kind, kind);
    assert.match(error.message, pattern);
    return true;
  });
}

test('parseTargetVersion normalizes bare and v-prefixed versions and rejects malformed input', () => {
  assert.deepEqual(parseTargetVersion('0.2.0'), { version: '0.2.0', tag: 'v0.2.0' });
  assert.deepEqual(parseTargetVersion('v0.2.0'), { version: '0.2.0', tag: 'v0.2.0' });
  assert.deepEqual(parseTargetVersion('1.2.3-rc.1'), { version: '1.2.3-rc.1', tag: 'v1.2.3-rc.1' });
  assert.deepEqual(parseTargetVersion('v1.2.3-beta.2'), { version: '1.2.3-beta.2', tag: 'v1.2.3-beta.2' });

  for (const bad of ['', 'latest', '0.2', 'v1.2.3/../../evil', 'vv0.2.0', '0.2.0+build', '1.2.3-']) {
    assertYeahError(() => parseTargetVersion(bad), 'usage', /version/i);
  }
});

test('parseReleaseBaseUrl extracts clean release base URL from repository field', () => {
  assert.equal(
    parseReleaseBaseUrl({ type: 'git', url: 'git+https://github.com/dimbrici/yet-another-harness.git' }),
    'https://github.com/dimbrici/yet-another-harness',
  );
  assert.equal(
    parseReleaseBaseUrl('https://github.com/dimbrici/yet-another-harness/'),
    'https://github.com/dimbrici/yet-another-harness',
  );
  assert.equal(
    parseReleaseBaseUrl('http://127.0.0.1:4321/dimbrici/yet-another-harness.git'),
    'http://127.0.0.1:4321/dimbrici/yet-another-harness',
  );
  assert.equal(
    parseReleaseBaseUrl('http://localhost:8080/repo'),
    'http://localhost:8080/repo',
  );

  assertYeahError(() => parseReleaseBaseUrl(undefined), 'prerequisite', /repository/);
  assertYeahError(() => parseReleaseBaseUrl(''), 'prerequisite', /repository/);
  assertYeahError(() => parseReleaseBaseUrl('ssh://git@example.com/a/b.git'), 'prerequisite', /https/);
  assertYeahError(() => parseReleaseBaseUrl('http://example.com/a/b'), 'prerequisite', /https/);
});

test('compareSemver orders core versions and prereleases correctly', () => {
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.equal(compareSemver('0.1.0', '0.2.0'), -1);
  assert.equal(compareSemver('0.10.0', '0.2.0'), 1);
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1);
  assert.equal(compareSemver('0.2.0-rc.1', '0.2.0'), -1);
  assert.equal(compareSemver('0.2.0', '0.2.0-rc.1'), 1);
  assert.equal(compareSemver('0.2.0-rc.1', '0.2.0-rc.2'), -1);
  assert.equal(compareSemver('0.2.0-rc.10', '0.2.0-rc.2'), 1);
  assert.equal(compareSemver('0.2.0-alpha', '0.2.0-beta'), -1);
  assert.equal(compareSemver('0.2.0-1', '0.2.0-alpha'), -1);
  assert.equal(compareSemver('0.2.0-alpha', '0.2.0-alpha.1'), -1);
});

test('detectInstallLayout distinguishes checkout, npm link, npx, global, and local layouts', () => {
  const root = tempDir('upgrade-layout');
  try {
    const checkout = path.join(root, 'checkout');
    fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
    assert.deepEqual(detectInstallLayout(checkout, '@dimbrici/yeah', 'darwin'), {
      kind: 'checkout',
      packageRoot: checkout,
    });

    // npm link: global-looking path that symlinks to a git checkout.
    const linkedPrefix = path.join(root, 'linked-prefix');
    const linkedPkg = path.join(linkedPrefix, 'lib', 'node_modules', '@dimbrici', 'yeah');
    fs.mkdirSync(path.dirname(linkedPkg), { recursive: true });
    fs.symlinkSync(checkout, linkedPkg, 'dir');
    assert.deepEqual(detectInstallLayout(linkedPkg, '@dimbrici/yeah', 'darwin'), {
      kind: 'checkout',
      packageRoot: linkedPkg,
    });

    // npx cache.
    const npxPkg = path.join(root, '.npm', '_npx', 'abc123', 'node_modules', '@dimbrici', 'yeah');
    fs.mkdirSync(npxPkg, { recursive: true });
    assert.deepEqual(detectInstallLayout(npxPkg, '@dimbrici/yeah', 'darwin'), {
      kind: 'npx',
      packageRoot: npxPkg,
    });

    // Global POSIX install.
    const globalPrefix = path.join(root, 'global-prefix');
    const globalPkg = path.join(globalPrefix, 'lib', 'node_modules', '@dimbrici', 'yeah');
    fs.mkdirSync(globalPkg, { recursive: true });
    assert.deepEqual(detectInstallLayout(globalPkg, '@dimbrici/yeah', 'darwin'), {
      kind: 'global',
      prefix: globalPrefix,
      packageRoot: globalPkg,
    });

    // Local project dependency on POSIX (no `lib/`).
    const project = path.join(root, 'project');
    const localPkg = path.join(project, 'node_modules', '@dimbrici', 'yeah');
    fs.mkdirSync(localPkg, { recursive: true });
    assert.deepEqual(detectInstallLayout(localPkg, '@dimbrici/yeah', 'darwin'), {
      kind: 'local',
      packageRoot: localPkg,
    });

    // Windows global prefix (no package.json at prefix) vs local project (has package.json).
    assert.deepEqual(detectInstallLayout(localPkg, '@dimbrici/yeah', 'win32'), {
      kind: 'global',
      prefix: project,
      packageRoot: localPkg,
    });
    fs.writeFileSync(path.join(project, 'package.json'), '{"name":"consumer"}\n');
    assert.deepEqual(detectInstallLayout(localPkg, '@dimbrici/yeah', 'win32'), {
      kind: 'local',
      packageRoot: localPkg,
    });
  } finally {
    cleanup(root);
  }
});

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): FetchLike {
  return async (url, init) => handler(url, init);
}

test('resolveLatestRelease parses absolute and relative redirect targets and builds tarball URLs', async () => {
  const base = 'https://github.com/dimbrici/yet-another-harness';
  let seenUrl = '';
  let seenRedirect = '';
  const abs = await resolveLatestRelease(
    base,
    fakeFetch((url, init) => {
      seenUrl = url;
      seenRedirect = init?.redirect ?? '';
      return new Response(null, {
        status: 302,
        headers: { location: `${base}/releases/tag/v0.2.0` },
      });
    }),
  );
  assert.equal(seenUrl, `${base}/releases/latest`);
  assert.equal(seenRedirect, 'manual');
  assert.deepEqual(abs, { version: '0.2.0', tag: 'v0.2.0' });
  assert.equal(tarballUrlFor(base, abs.tag), `${base}/releases/download/v0.2.0/yeah.tgz`);

  const rel = await resolveLatestRelease(
    base,
    fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: '/dimbrici/yet-another-harness/releases/tag/v0.3.0-rc.1' },
        }),
    ),
  );
  assert.deepEqual(rel, { version: '0.3.0-rc.1', tag: 'v0.3.0-rc.1' });
});

test('resolveLatestRelease reports fetch errors on missing releases, bad redirects, HTTP errors, and network failures', async () => {
  const base = 'https://github.com/dimbrici/yet-another-harness';

  await assert.rejects(
    () =>
      resolveLatestRelease(
        base,
        fakeFetch(() => new Response(null, { status: 302, headers: { location: `${base}/releases` } })),
      ),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /no releases/i.test(error.message),
  );

  await assert.rejects(
    () => resolveLatestRelease(base, fakeFetch(() => new Response(null, { status: 404 }))),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /no releases/i.test(error.message),
  );

  await assert.rejects(
    () => resolveLatestRelease(base, fakeFetch(() => new Response(null, { status: 503 }))),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /503/.test(error.message),
  );

  await assert.rejects(
    () => resolveLatestRelease(base, fakeFetch(() => new Response(null, { status: 302 }))),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /location/i.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveLatestRelease(
        base,
        fakeFetch(
          () =>
            new Response(null, {
              status: 302,
              headers: { location: 'https://evil.example/dimbrici/yet-another-harness/releases/tag/v9.9.9' },
            }),
        ),
      ),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /cross-origin/i.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveLatestRelease(
        base,
        fakeFetch(() => new Response(null, { status: 302, headers: { location: `${base}/other` } })),
      ),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /unexpected redirect/i.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveLatestRelease(
        base,
        fakeFetch(() => {
          throw new Error('ECONNREFUSED');
        }),
      ),
    (error: unknown) => error instanceof YeahError && error.kind === 'fetch' && /ECONNREFUSED/.test(error.message),
  );
});

test('planUpgrade decides upgrade, up-to-date, ahead, downgrade, and forced reinstall', () => {
  const base = {
    tarballUrl: 'https://github.com/dimbrici/yet-another-harness/releases/download/v0.2.0/yeah.tgz',
    prefix: '/opt/node',
    target: { version: '0.2.0', tag: 'v0.2.0' },
  };

  assert.equal(
    planUpgrade({ ...base, currentVersion: '0.1.0', explicitTarget: false, force: false }).kind,
    'install',
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.1.0', explicitTarget: false, force: false }),
    { ...base, kind: 'install', direction: 'upgrade', currentVersion: '0.1.0' },
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.2.0', explicitTarget: false, force: false }),
    { ...base, kind: 'up-to-date', reason: 'same', currentVersion: '0.2.0' },
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.3.0', explicitTarget: false, force: false }),
    { ...base, kind: 'up-to-date', reason: 'ahead', currentVersion: '0.3.0' },
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.3.0', explicitTarget: true, force: false }),
    { ...base, kind: 'install', direction: 'downgrade', currentVersion: '0.3.0' },
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.3.0', explicitTarget: false, force: true }),
    { ...base, kind: 'install', direction: 'downgrade', currentVersion: '0.3.0' },
  );
  assert.deepEqual(
    planUpgrade({ ...base, currentVersion: '0.2.0', explicitTarget: false, force: true }),
    { ...base, kind: 'install', direction: 'reinstall', currentVersion: '0.2.0' },
  );
});

function makeGlobalInstall(
  root: string,
  version: string,
  shortSha = 'aaaaaaaaaaaa',
  repository = 'git+https://github.com/dimbrici/yet-another-harness.git',
): { prefix: string; pkgRoot: string } {
  const prefix = path.join(root, 'prefix');
  const pkgRoot = path.join(prefix, 'lib', 'node_modules', '@dimbrici', 'yeah');
  fs.mkdirSync(pkgRoot, { recursive: true });
  fs.writeFileSync(
    path.join(pkgRoot, 'package.json'),
    `${JSON.stringify({ name: '@dimbrici/yeah', version, repository: { type: 'git', url: repository } }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(pkgRoot, '.yeah-framework.json'),
    `${JSON.stringify({ schemaVersion: 1, sha: shortSha.padEnd(40, '0'), shortSha }, null, 2)}\n`,
  );
  return { prefix, pkgRoot };
}

function okNpm(stdout = '11.0.0\n'): RunResult {
  return { code: 0, stdout, stderr: '', command: 'npm' };
}

test('runUpgrade refuses old Node, non-global layouts, and missing npm before touching network', async () => {
  const root = tempDir('upgrade-prereq');
  try {
    const { pkgRoot } = makeGlobalInstall(root, '0.1.0');
    let fetched = false;
    const noFetch = fakeFetch(() => {
      fetched = true;
      return new Response(null, { status: 500 });
    });

    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: pkgRoot,
          packageName: '@dimbrici/yeah',
          target: { kind: 'latest' },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: () => okNpm(),
          nodeVersion: '20.18.0',
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'prerequisite' && /node >= 22/.test(error.message),
    );
    assert.equal(fetched, false);

    // Git checkout refused.
    const checkout = path.join(root, 'checkout');
    fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: checkout,
          packageName: '@dimbrici/yeah',
          target: { kind: 'latest' },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: () => okNpm(),
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'prerequisite' && /git checkout/.test(error.message),
    );

    // npx refused.
    const npxPkg = path.join(root, '_npx', 'hash', 'node_modules', '@dimbrici', 'yeah');
    fs.mkdirSync(npxPkg, { recursive: true });
    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: npxPkg,
          packageName: '@dimbrici/yeah',
          target: { kind: 'latest' },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: () => okNpm(),
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'prerequisite' && /npx/.test(error.message),
    );

    // Missing npm refused.
    const missingNpm: RunNpm = () => {
      throw new YeahError('internal', 'cannot run npm --version: spawnSync npm ENOENT');
    };
    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: pkgRoot,
          packageName: '@dimbrici/yeah',
          target: { kind: 'latest' },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: missingNpm,
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'prerequisite' && /npm/.test(error.message),
    );
    assert.equal(fetched, false);
  } finally {
    cleanup(root);
  }
});

test('runUpgrade short-circuits when already up to date or ahead of latest without invoking npm install', async () => {
  const root = tempDir('upgrade-uptodate');
  try {
    const { pkgRoot } = makeGlobalInstall(root, '0.2.0', 'bbbbbbbbbbbb');
    const calls: string[][] = [];
    const runNpm: RunNpm = (args) => {
      calls.push(args);
      return okNpm();
    };
    const fetchLatest = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/dimbrici/yet-another-harness/releases/tag/v0.2.0' },
        }),
    );

    const lines: string[] = [];
    const same = await runUpgrade({
      packageRoot: pkgRoot,
      packageName: '@dimbrici/yeah',
      target: { kind: 'latest' },
      dryRun: false,
      force: false,
      sink: (line) => lines.push(line),
      fetch: fetchLatest,
      runNpm,
      platform: 'darwin',
    });
    assert.deepEqual(same, { exitCode: 0, changed: false, previousVersion: '0.2.0', targetVersion: '0.2.0' });
    assert.deepEqual(calls, [['--version']]);
    assert.ok(lines.some((line) => line.includes('already up to date (0.2.0)')), lines.join('\n'));

    // Ahead of latest.
    const { pkgRoot: aheadRoot } = makeGlobalInstall(path.join(root, 'ahead'), '0.3.0', 'cccccccccccc');
    const aheadLines: string[] = [];
    const ahead = await runUpgrade({
      packageRoot: aheadRoot,
      packageName: '@dimbrici/yeah',
      target: { kind: 'latest' },
      dryRun: false,
      force: false,
      sink: (line) => aheadLines.push(line),
      fetch: fetchLatest,
      runNpm,
      platform: 'darwin',
    });
    assert.deepEqual(ahead, { exitCode: 0, changed: false, previousVersion: '0.3.0', targetVersion: '0.2.0' });
    assert.ok(aheadLines.some((line) => line.includes('already ahead of latest')), aheadLines.join('\n'));
  } finally {
    cleanup(root);
  }
});

test('runUpgrade --dry-run reports plan and skips npm install', async () => {
  const root = tempDir('upgrade-dry-run');
  try {
    const { prefix, pkgRoot } = makeGlobalInstall(root, '0.1.0', 'aaaaaaaaaaaa');
    const calls: string[][] = [];
    const runNpm: RunNpm = (args) => {
      calls.push(args);
      return okNpm();
    };
    const fetchLatest = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/dimbrici/yet-another-harness/releases/tag/v0.2.0' },
        }),
    );
    const lines: string[] = [];
    const result = await runUpgrade({
      packageRoot: pkgRoot,
      packageName: '@dimbrici/yeah',
      target: { kind: 'latest' },
      dryRun: true,
      force: false,
      sink: (line) => lines.push(line),
      fetch: fetchLatest,
      runNpm,
      platform: 'darwin',
    });
    assert.deepEqual(result, { exitCode: 0, changed: false, previousVersion: '0.1.0', targetVersion: '0.2.0' });
    assert.deepEqual(calls, [['--version']]);
    const text = lines.join('\n');
    assert.match(text, /source:\s+https:\/\/github\.com\/dimbrici\/yet-another-harness\/releases\/download\/v0\.2\.0\/yeah\.tgz/);
    assert.ok(text.includes(`prefix:  ${prefix}`), text);
    assert.match(text, /dry-run: would upgrade 0\.1\.0 -> 0\.2\.0/);
  } finally {
    cleanup(root);
  }
});

test('runUpgrade executes npm i -g in the exact prefix and verifies the upgraded version', async () => {
  const root = tempDir('upgrade-apply');
  try {
    const { prefix, pkgRoot } = makeGlobalInstall(root, '0.1.0', 'aaaaaaaaaaaa');
    const calls: string[][] = [];
    const runNpm: RunNpm = (args) => {
      calls.push(args);
      if (args[0] === 'i') {
        fs.writeFileSync(
          path.join(pkgRoot, 'package.json'),
          `${JSON.stringify({ name: '@dimbrici/yeah', version: '0.2.0', repository: 'https://github.com/dimbrici/yet-another-harness.git' }, null, 2)}\n`,
        );
        fs.writeFileSync(
          path.join(pkgRoot, '.yeah-framework.json'),
          `${JSON.stringify({ schemaVersion: 1, sha: 'b'.repeat(40), shortSha: 'bbbbbbbbbbbb' }, null, 2)}\n`,
        );
      }
      return okNpm();
    };
    const fetchLatest = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/dimbrici/yet-another-harness/releases/tag/v0.2.0' },
        }),
    );
    const lines: string[] = [];
    const result = await runUpgrade({
      packageRoot: pkgRoot,
      packageName: '@dimbrici/yeah',
      target: { kind: 'latest' },
      dryRun: false,
      force: false,
      sink: (line) => lines.push(line),
      fetch: fetchLatest,
      runNpm,
      platform: 'darwin',
    });
    assert.deepEqual(result, { exitCode: 0, changed: true, previousVersion: '0.1.0', targetVersion: '0.2.0' });
    assert.deepEqual(calls[1], [
      'i',
      '-g',
      '--prefix',
      prefix,
      '--no-audit',
      '--no-fund',
      '--prefer-online',
      'https://github.com/dimbrici/yet-another-harness/releases/download/v0.2.0/yeah.tgz',
    ]);
    const text = lines.join('\n');
    assert.match(text, /upgrade: upgrade complete 0\.1\.0 -> 0\.2\.0 \(bbbbbbbbbbbb\)/);
    assert.match(text, /yeah diff.*yeah init/);
  } finally {
    cleanup(root);
  }
});

test('runUpgrade --to skips /releases/latest and reports apply errors on npm failure or version mismatch', async () => {
  const root = tempDir('upgrade-errors');
  try {
    const { pkgRoot } = makeGlobalInstall(root, '0.2.0', 'bbbbbbbbbbbb');
    let fetched = false;
    const noFetch = fakeFetch(() => {
      fetched = true;
      return new Response(null, { status: 500 });
    });

    // npm i -g failure -> apply error.
    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: pkgRoot,
          packageName: '@dimbrici/yeah',
          target: { kind: 'tag', release: parseTargetVersion('0.1.0') },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: (args) =>
            args[0] === '--version'
              ? okNpm()
              : { code: 1, stdout: '', stderr: 'npm error EACCES permission denied', command: 'npm i -g' },
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'apply' && /EACCES/.test(error.message),
    );
    assert.equal(fetched, false);

    // npm exits 0, but disk version did not change to target -> apply error.
    await assert.rejects(
      () =>
        runUpgrade({
          packageRoot: pkgRoot,
          packageName: '@dimbrici/yeah',
          target: { kind: 'tag', release: parseTargetVersion('0.1.0') },
          dryRun: false,
          force: false,
          sink: () => {},
          fetch: noFetch,
          runNpm: () => okNpm(),
          platform: 'darwin',
        }),
      (error: unknown) => error instanceof YeahError && error.kind === 'apply' && /expected installed version 0\.1\.0/.test(error.message),
    );
  } finally {
    cleanup(root);
  }
});

test('cli: parseArgs accepts upgrade options and rejects unrelated flags or bad versions', () => {
  const plain = parseArgs(['upgrade']);
  assert.equal(plain.verb, 'upgrade');
  assert.equal(plain.to, null);
  assert.equal(plain.dryRun, false);
  assert.equal(plain.force, false);

  const configured = parseArgs(['upgrade', '--to', 'v0.2.0', '--dry-run', '--force']);
  assert.equal(configured.verb, 'upgrade');
  assert.deepEqual(configured.to, { version: '0.2.0', tag: 'v0.2.0' });
  assert.equal(configured.dryRun, true);
  assert.equal(configured.force, true);

  assert.equal(parseArgs(['upgrade', '--help']).help, true);

  assertYeahError(() => parseArgs(['upgrade', '--to']), 'usage', /--to needs a value/);
  assertYeahError(() => parseArgs(['upgrade', '--to', 'not-a-version']), 'usage', /invalid version/);
  assertYeahError(() => parseArgs(['upgrade', '--remote', 'https://example.com']), 'usage', /unknown option "--remote" for upgrade/);
  assertYeahError(() => parseArgs(['upgrade', '--identity', 'recorded']), 'usage', /unknown option "--identity" for upgrade/);
  assertYeahError(() => parseArgs(['init', '--to', '0.2.0']), 'usage', /unknown option "--to"/);
  assertYeahError(() => parseArgs(['init', '--force']), 'usage', /unknown option "--force"/);
});

test('cli: yeah --help lists upgrade and running upgrade from a git checkout exits 3', () => {
  const home = tempDir('upgrade-cli-home');
  try {
    const help = runCli(['--help'], cliEnv(home));
    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /yeah upgrade \[--to <version>\] \[--dry-run\] \[--force\]/);

    const upgrade = runCli(['upgrade'], cliEnv(home));
    assert.equal(upgrade.code, EXIT_CODES.prerequisite, upgrade.stdout);
    assert.match(upgrade.stdout, /error \(prerequisite\): cannot self-upgrade from a git checkout/);
  } finally {
    cleanup(home);
  }
});
