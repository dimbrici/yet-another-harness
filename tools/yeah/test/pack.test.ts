// The published package is a real, self-contained copy: payload parity with a git
// root, no link back to any checkout.
//
// `npm pack` runs prepack (esbuild bundle plus the framework marker) and postpack
// (marker removal) against an isolated working copy, so the real checkout never gets
// a dist/ or a marker while other test files run. The tarball is installed globally
// into a temporary prefix and driven from there, then the tarball and the working
// copy are deleted before the installed copy is checked again. Needs npm and the
// esbuild devDependency; skipped when node_modules/esbuild is absent, except in CI
// (CI set), where a missing devDependency fails instead of passing vacuously.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import test from 'node:test';
import { collectRepoPayload } from '../map.ts';
import {
  REPO_ROOT,
  cleanup,
  cliEnv,
  hashTree,
  makeRepoProject,
  readInitRecordFile,
  tempDir,
} from './fixture.ts';

type Sh = { code: number; stdout: string; stderr: string };

function sh(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Sh {
  const result = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8' });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function shAsync(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Sh> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function ok(result: Sh, what: string): void {
  assert.equal(result.code, 0, `${what} exited ${result.code}:\n${result.stdout}\n${result.stderr}`);
}

function copyWorkingTree(dest: string): void {
  const listed = sh(
    'git',
    ['-C', REPO_ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { env: GIT_ENV },
  );
  ok(listed, 'git ls-files');
  const files = listed.stdout
    .split('\0')
    .filter((rel) => rel !== '')
    .filter((rel) => fs.existsSync(path.join(REPO_ROOT, rel)));
  for (const rel of files) {
    const src = path.join(REPO_ROOT, rel);
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(src, target);
    fs.chmodSync(target, fs.statSync(src).mode);
  }
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(dest, 'node_modules'), 'dir');
}

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'yeah test',
  GIT_AUTHOR_EMAIL: 'yeah-test@example.com',
  GIT_COMMITTER_NAME: 'yeah test',
  GIT_COMMITTER_EMAIL: 'yeah-test@example.com',
};

const ESBUILD = path.join(REPO_ROOT, 'node_modules', 'esbuild');
const MISSING = !fs.existsSync(ESBUILD);
const SKIP = MISSING && !process.env.CI ? 'node_modules/esbuild is absent; run npm ci to build and pack the package' : false;

type PackInfo = { filename: string; files: Array<{ path: string }> };

// npm may print prepack output ahead of the JSON document, so the document starts at
// the first line that opens with '[' and ends at the last line that closes with ']'.
function parsePackJson(stdout: string): PackInfo[] {
  if (stdout.startsWith('[')) return JSON.parse(stdout) as PackInfo[];
  const lines = stdout.split('\n');
  const start = lines.findIndex((line) => line.startsWith('['));
  const end = lines.findLastIndex((line) => line.startsWith(']'));
  assert.ok(start >= 0 && end >= start, `no JSON document in npm pack output:\n${stdout}`);
  return JSON.parse(lines.slice(start, end + 1).join('\n')) as PackInfo[];
}

test('pack: the tarball installs a real copy that runs with no checkout behind it', {
  skip: SKIP,
  timeout: 300_000,
}, () => {
  assert.ok(!MISSING, 'node_modules/esbuild is absent in CI; run npm ci before npm test');
  const root = tempDir('pack');
  try {
    // Step 1: an isolated working copy of every tracked and unignored file.
    const copy = path.join(root, 'work');
    copyWorkingTree(copy);

    ok(sh('git', ['init', '-q', '--initial-branch=main'], { cwd: copy, env: GIT_ENV }), 'git init');
    ok(sh('git', ['add', '-A'], { cwd: copy, env: GIT_ENV }), 'git add');
    ok(sh('git', ['commit', '-q', '-m', 'pack-test'], { cwd: copy, env: GIT_ENV }), 'git commit');
    const sha = sh('git', ['-C', copy, 'rev-parse', 'HEAD'], { env: GIT_ENV });
    ok(sha, 'git rev-parse');
    const headSha = sha.stdout.trim();

    // Step 2: pack. prepack writes the marker and dist/; postpack removes the marker.
    const out = path.join(root, 'out');
    fs.mkdirSync(out, { recursive: true });
    const packEnv: NodeJS.ProcessEnv = {
      ...GIT_ENV,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    };
    const packed = sh('npm', ['pack', '--json', '--pack-destination', out], { cwd: copy, env: packEnv });
    ok(packed, 'npm pack');
    const [info] = parsePackJson(packed.stdout);
    assert.ok(info, `npm pack reported no tarball:\n${packed.stdout}`);
    const tgz = path.join(root, 'out', info.filename);
    const packedPaths = new Set(info.files.map((f) => f.path));

    // Step 3: tarball contents match the repo-mode payload exactly.
    const payload = collectRepoPayload(copy).map((f) => f.sourcePath);
    assert.ok(payload.length > 0, 'the payload is not empty');
    for (const rel of payload) {
      assert.ok(packedPaths.has(rel), `payload file ${rel} is missing from the tarball`);
    }
    assert.ok(packedPaths.has('dist/yeah.js'), 'the tarball ships dist/yeah.js');
    assert.ok(packedPaths.has('.yeah-framework.json'), 'the tarball ships the framework marker');
    assert.ok(packedPaths.has('package.json'), 'the tarball ships package.json');
    assert.deepEqual(
      [...packedPaths].filter((p) => p.startsWith('framework/')).sort(),
      [...payload].sort(),
      'the package ships exactly the repo-mode payload under framework/',
    );
    for (const prefix of ['tools/', 'pi-extensions/', 'docs/', 'node_modules/']) {
      const leaked = [...packedPaths].filter((p) => p.startsWith(prefix));
      assert.deepEqual(leaked, [], `the tarball ships nothing under ${prefix}`);
    }
    const testFiles = [...packedPaths].filter((p) => /\.test\.|(^|\/)test\//.test(p));
    assert.deepEqual(testFiles, [], 'the tarball ships no test files');
    assert.ok(
      !fs.existsSync(path.join(copy, '.yeah-framework.json')),
      'postpack removed the marker from the working copy',
    );

    // Step 4: global install into a temporary prefix, as a real copy.
    const prefix = path.join(root, 'prefix');
    ok(
      sh('npm', ['i', '-g', '--prefix', prefix, '--no-audit', '--no-fund', tgz], { env: packEnv }),
      'npm i -g',
    );
    const pkgDir = path.join(prefix, 'lib', 'node_modules', '@dimbrici', 'yeah');
    assert.equal(fs.lstatSync(pkgDir).isSymbolicLink(), false, 'a real copy, not a link to a folder');
    assert.ok(fs.lstatSync(pkgDir).isDirectory(), 'a real copy, not a link to a folder');
    const marker = JSON.parse(fs.readFileSync(path.join(pkgDir, '.yeah-framework.json'), 'utf8')) as {
      schemaVersion?: number;
      sha?: string;
      shortSha?: string;
    };
    assert.equal(marker.sha, headSha, 'the installed marker names the packed commit');
    assert.equal(marker.schemaVersion, 1, 'the installed marker has schemaVersion 1');
    assert.ok(marker.shortSha, 'the installed marker carries a shortSha');
    const shortSha = marker.shortSha as string;
    const bin = path.join(prefix, 'bin', 'yeah');

    // Step 5: run the installed bin. The node binary's directory is on PATH so the
    // `#!/usr/bin/env node` line resolves.
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    const base = cliEnv(home);
    const env: Record<string, string> = {
      ...base,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${base.PATH ?? ''}`,
    };

    const help = sh(bin, ['--help'], { env });
    ok(help, 'yeah --help');
    assert.ok(help.stdout.startsWith('yeah — '), `yeah --help starts with the banner: ${help.stdout}`);

    const version = sh(bin, ['--version'], { env });
    ok(version, 'yeah --version');
    assert.equal(version.stdout.trim(), `0.1.0 (${shortSha})`, 'yeah --version names the package and commit');

    const projectA = makeRepoProject(path.join(root, 'project-a'));
    const dry = sh(bin, ['init', '--project', projectA, '--dry-run'], { env });
    ok(dry, 'yeah init --dry-run');
    assert.ok(dry.stdout.includes(`sha=${shortSha}`), `dry run names the installed commit: ${dry.stdout}`);
    assert.ok(!fs.existsSync(path.join(projectA, '.planning')), 'a dry run writes nothing');

    const init = sh(bin, ['init', '--project', projectA], { env });
    ok(init, 'yeah init');
    assert.equal(readInitRecordFile(projectA).sha, headSha, 'the init record names the packed commit');
    assert.match(init.stdout, /guidance: .*npm i -g https:\/\/github\.com\/dimbrici\/yet-another-harness\/releases\/latest\/download\/yeah\.tgz/, 'the first init names the release tarball');
    assert.ok(!dry.stdout.includes('is an installed copy of'), `default ref is not noisy: ${dry.stdout}`);
    assert.ok(!init.stdout.includes('is an installed copy of'), `default ref is not noisy: ${init.stdout}`);

    // A symbolic ref against the installed copy resolves to its one commit, and says so.
    const projectRef = makeRepoProject(path.join(root, 'project-ref'));
    const otherRef = sh(bin, ['init', '--project', projectRef, '--dry-run', '--ref', 'some-other-ref'], { env });
    ok(otherRef, 'yeah init --dry-run --ref some-other-ref');
    assert.ok(
      otherRef.stdout.includes('--ref some-other-ref resolves to that commit'),
      `a symbolic ref against an installed copy is named: ${otherRef.stdout}`,
    );
    assert.ok(otherRef.stdout.includes(`sha=${shortSha}`), `the note names the installed commit: ${otherRef.stdout}`);

    // Step 6: payload parity with a git root.
    const projectB = makeRepoProject(path.join(root, 'project-b'));
    const checkout = spawnSync(
      process.execPath,
      [path.join(copy, 'tools', 'yeah', 'cli.ts'), 'init', '--project', projectB, '--framework', copy],
      { cwd: copy, env: base, encoding: 'utf8' },
    );
    assert.equal(checkout.status, 0, `checkout init failed:\n${checkout.stdout}\n${checkout.stderr}`);
    assert.equal(readInitRecordFile(projectB).sha, headSha, 'the checkout init record names the same commit');

    const treeA = hashTree(path.join(projectA, '.planning', 'orch'));
    const treeB = hashTree(path.join(projectB, '.planning', 'orch'));
    treeA.delete('init-record.json');
    treeB.delete('init-record.json');
    assert.ok(treeA.size > 0, 'the installed init wrote a payload');
    for (const rel of treeA.keys()) {
      assert.ok(!rel.endsWith('.yeah-framework.json'), `the marker never becomes a payload path: ${rel}`);
    }
    assert.deepEqual(
      [...treeA.entries()],
      [...treeB.entries()],
      'installed package and git root install byte-identical payloads',
    );
    assert.deepEqual(
      readInitRecordFile(projectA).installedPaths,
      readInitRecordFile(projectB).installedPaths,
      'installed package and git root record the same installed paths',
    );

    // Step 7: no link back. The tarball and the working copy are gone; the installed
    // copy still checks clean.
    fs.rmSync(tgz);
    fs.rmSync(copy, { recursive: true, force: true });
    const check = sh(bin, ['check', '--project', projectA], { env });
    ok(check, 'yeah check after the tarball and working copy are removed');
    assert.match(check.stdout, /^check: pass /m, 'the installed copy works with the tarball and the working copy gone');
  } finally {
    cleanup(root);
  }
});

test('pack: installed yeah upgrade updates in place, is idempotent, and supports --to', {
  skip: SKIP,
  timeout: 300_000,
}, async () => {
  assert.ok(!MISSING, 'node_modules/esbuild is absent in CI; run npm ci before npm test');
  const root = tempDir('pack-upgrade');
  const assets = new Map<string, Buffer>();
  const latestTag = 'v0.2.0';
  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? '';
    if (reqUrl === '/dimbrici/yet-another-harness/releases/latest') {
      res.writeHead(302, { Location: `/dimbrici/yet-another-harness/releases/tag/${latestTag}` });
      res.end();
      return;
    }
    const prefix = '/dimbrici/yet-another-harness/releases/download/';
    if (reqUrl.startsWith(prefix) && reqUrl.endsWith('/yeah.tgz')) {
      const tag = reqUrl.slice(prefix.length, -'/yeah.tgz'.length);
      const body = assets.get(tag);
      if (body !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': String(body.length) });
        res.end(body);
        return;
      }
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', 'server bound to a TCP port');
  const repoUrl = `http://127.0.0.1:${address.port}/dimbrici/yet-another-harness.git`;

  try {
    const copy = path.join(root, 'work');
    copyWorkingTree(copy);
    const out = path.join(root, 'out');
    fs.mkdirSync(out, { recursive: true });
    const packEnv: NodeJS.ProcessEnv = {
      ...GIT_ENV,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    };

    const writePkg = (version: string) => {
      const pkgPath = path.join(copy, 'package.json');
      const manifest = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
      manifest.version = version;
      manifest.repository = { type: 'git', url: `git+${repoUrl}` };
      fs.writeFileSync(pkgPath, `${JSON.stringify(manifest, null, 2)}\n`);
    };

    const commitAndPack = (version: string): { shortSha: string; tgz: string } => {
      writePkg(version);
      ok(sh('git', ['add', '-A'], { cwd: copy, env: GIT_ENV }), `git add ${version}`);
      ok(sh('git', ['commit', '-q', '-m', `release ${version}`], { cwd: copy, env: GIT_ENV }), `git commit ${version}`);
      const sha = sh('git', ['-C', copy, 'rev-parse', 'HEAD'], { env: GIT_ENV });
      ok(sha, `git rev-parse ${version}`);
      const packed = sh('npm', ['pack', '--json', '--pack-destination', out], { cwd: copy, env: packEnv });
      ok(packed, `npm pack ${version}`);
      const [info] = parsePackJson(packed.stdout);
      const tgz = path.join(out, info.filename);
      assets.set(`v${version}`, fs.readFileSync(tgz));
      return { shortSha: sha.stdout.trim().slice(0, 12), tgz };
    };

    ok(sh('git', ['init', '-q', '--initial-branch=main'], { cwd: copy, env: GIT_ENV }), 'git init');
    const v1 = commitAndPack('0.1.0');
    const v2 = commitAndPack('0.2.0');

    // Install v0.1.0 into a temporary global prefix.
    const prefix = path.join(root, 'prefix');
    ok(sh('npm', ['i', '-g', '--prefix', prefix, '--no-audit', '--no-fund', v1.tgz], { env: packEnv }), 'install 0.1.0');
    const bin = path.join(prefix, 'bin', 'yeah');
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    const base = cliEnv(home);
    const env: Record<string, string> = {
      ...base,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${base.PATH ?? ''}`,
    };

    const before = await shAsync(bin, ['--version'], { env });
    ok(before, 'yeah --version before upgrade');
    assert.equal(before.stdout.trim(), `0.1.0 (${v1.shortSha})`);

    // Dry run writes nothing.
    const dry = await shAsync(bin, ['upgrade', '--dry-run'], { env });
    ok(dry, 'yeah upgrade --dry-run');
    assert.match(dry.stdout, /dry-run: would upgrade 0\.1\.0 -> 0\.2\.0/);
    const stillV1 = await shAsync(bin, ['--version'], { env });
    assert.equal(stillV1.stdout.trim(), `0.1.0 (${v1.shortSha})`);

    // Real upgrade 0.1.0 -> 0.2.0.
    const upgraded = await shAsync(bin, ['upgrade'], { env });
    ok(upgraded, 'yeah upgrade');
    assert.match(upgraded.stdout, new RegExp(`upgrade: upgrade complete 0\\.1\\.0 -> 0\\.2\\.0 \\(${v2.shortSha}\\)`));
    const after = await shAsync(bin, ['--version'], { env });
    assert.equal(after.stdout.trim(), `0.2.0 (${v2.shortSha})`);

    // Second run is an idempotent no-op.
    const repeat = await shAsync(bin, ['upgrade'], { env });
    ok(repeat, 'yeah upgrade repeat');
    assert.match(repeat.stdout, /upgrade: already up to date \(0\.2\.0\)/);

    // Explicit --to downgrades cleanly to v0.1.0.
    const downgraded = await shAsync(bin, ['upgrade', '--to', '0.1.0'], { env });
    ok(downgraded, 'yeah upgrade --to 0.1.0');
    assert.match(downgraded.stdout, new RegExp(`upgrade: downgrade complete 0\\.2\\.0 -> 0\\.1\\.0 \\(${v1.shortSha}\\)`));
    const back = await shAsync(bin, ['--version'], { env });
    assert.equal(back.stdout.trim(), `0.1.0 (${v1.shortSha})`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(root);
  }
});
