// Self-upgrade for the installed `@dimbrici/yeah` CLI.
//
// Resolves the target release tag from the GitHub Releases redirect (or an
// explicit `--to <version>`), verifies that `yeah` is running from a global npm
// installation, and delegates the in-place upgrade to `npm i -g --prefix <prefix>`.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkNodeFloor, INSTALLED_FRAMEWORK_MARKER, type Sink } from './repo.ts';
import { readJsonIfExists, run, YeahError, type RunOptions, type RunResult } from './util.ts';

export const STABLE_ASSET_NAME = 'yeah.tgz';

export type ReleaseVersion = {
  version: string;
  tag: string;
};

const SEMVER_CORE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_ID = /^\d+$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function parseTargetVersion(raw: string): ReleaseVersion {
  const match = SEMVER_CORE.exec(raw.trim());
  if (match === null) {
    throw new YeahError(
      'usage',
      `invalid version ${JSON.stringify(raw)}; expected a release version like 0.2.0 or v0.2.0`,
    );
  }
  const version = `${match[1]}.${match[2]}.${match[3]}${match[4] === undefined ? '' : `-${match[4]}`}`;
  return { version, tag: `v${version}` };
}

function extractRepositoryUrl(repository: unknown): string {
  if (typeof repository === 'string') return repository.trim();
  if (typeof repository === 'object' && repository !== null && 'url' in repository) {
    const url = (repository as { url?: unknown }).url;
    if (typeof url === 'string') return url.trim();
  }
  return '';
}

export function parseReleaseBaseUrl(repository: unknown): string {
  const raw = extractRepositoryUrl(repository);
  if (raw === '') {
    throw new YeahError('prerequisite', 'package.json has no repository URL to resolve releases from');
  }
  const cleaned = raw.replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new YeahError('prerequisite', `invalid repository URL in package.json: ${raw}`);
  }
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isHttps && !isLoopbackHttp) {
    throw new YeahError(
      'prerequisite',
      `release base URL must use https (got ${parsed.protocol} from ${raw})`,
    );
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

type SemverParts = {
  core: [number, number, number];
  prerelease: string[];
};

function parseSemverParts(version: string): SemverParts {
  const match = SEMVER_CORE.exec(version.trim());
  if (match === null) {
    throw new YeahError('internal', `cannot parse SemVer version ${JSON.stringify(version)}`);
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function compareNumbers(a: number, b: number): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function comparePrereleaseId(a: string, b: string): -1 | 0 | 1 {
  const aNum = NUMERIC_ID.test(a);
  const bNum = NUMERIC_ID.test(b);
  if (aNum && bNum) return compareNumbers(Number(a), Number(b));
  if (aNum) return -1;
  if (bNum) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function comparePrerelease(a: string[], b: string[]): -1 | 0 | 1 {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = comparePrereleaseId(a[i], b[i]);
    if (diff !== 0) return diff;
  }
  return compareNumbers(a.length, b.length);
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const left = parseSemverParts(a);
  const right = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = compareNumbers(left.core[i], right.core[i]);
    if (diff !== 0) return diff;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

export type InstallLayout =
  | { kind: 'global'; prefix: string; packageRoot: string }
  | { kind: 'checkout'; packageRoot: string }
  | { kind: 'npx'; packageRoot: string }
  | { kind: 'local'; packageRoot: string };

function hasGitMetadata(dir: string): boolean {
  if (fs.existsSync(path.join(dir, '.git'))) return true;
  try {
    const real = fs.realpathSync(dir);
    return real !== dir && fs.existsSync(path.join(real, '.git'));
  } catch {
    return false;
  }
}

function stripTrailingSegments(dir: string, suffix: string[]): string | null {
  let cursor = dir;
  for (let i = suffix.length - 1; i >= 0; i -= 1) {
    if (path.basename(cursor) !== suffix[i]) return null;
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
  return cursor;
}

export function detectInstallLayout(
  pkgRoot: string,
  packageName: string,
  platform: NodeJS.Platform = process.platform,
): InstallLayout {
  const resolved = path.resolve(pkgRoot);
  if (hasGitMetadata(resolved)) {
    return { kind: 'checkout', packageRoot: resolved };
  }
  const segments = resolved.split(path.sep);
  if (segments.includes('_npx')) {
    return { kind: 'npx', packageRoot: resolved };
  }
  const nameSegments = packageName.split('/');
  const posixPrefix = stripTrailingSegments(resolved, ['lib', 'node_modules', ...nameSegments]);
  if (posixPrefix !== null) {
    return { kind: 'global', prefix: posixPrefix, packageRoot: resolved };
  }
  if (platform === 'win32') {
    const winPrefix = stripTrailingSegments(resolved, ['node_modules', ...nameSegments]);
    if (winPrefix !== null && !fs.existsSync(path.join(winPrefix, 'package.json'))) {
      return { kind: 'global', prefix: winPrefix, packageRoot: resolved };
    }
  }
  return { kind: 'local', packageRoot: resolved };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RELEASE_TAG_PATH = /\/releases\/tag\/(v\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/;
const RESOLVE_TIMEOUT_MS = 15_000;

export function tarballUrlFor(releaseBaseUrl: string, tag: string): string {
  return `${releaseBaseUrl}/releases/download/${tag}/${STABLE_ASSET_NAME}`;
}

function parseRedirectLocation(latestUrl: string, location: string | null): ReleaseVersion {
  if (location === null || location.trim() === '') {
    throw new YeahError('fetch', `redirect from ${latestUrl} carried no Location header`);
  }
  let target: URL;
  try {
    target = new URL(location, latestUrl);
  } catch {
    throw new YeahError('fetch', `invalid redirect Location from ${latestUrl}: ${location}`);
  }
  if (target.origin !== new URL(latestUrl).origin) {
    throw new YeahError('fetch', `unexpected cross-origin redirect from ${latestUrl}: ${target.toString()}`);
  }
  const match = RELEASE_TAG_PATH.exec(target.pathname);
  if (match !== null) {
    return parseTargetVersion(match[1]);
  }
  if (/\/releases\/?$/.test(target.pathname)) {
    throw new YeahError('fetch', `no releases published yet at ${latestUrl}`);
  }
  throw new YeahError('fetch', `unexpected redirect target from ${latestUrl}: ${target.toString()}`);
}

export async function resolveLatestRelease(
  releaseBaseUrl: string,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<ReleaseVersion> {
  const latestUrl = `${releaseBaseUrl}/releases/latest`;
  let response: Response;
  try {
    response = await fetchImpl(latestUrl, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new YeahError('fetch', `cannot reach ${latestUrl}: ${detail}`);
  }
  if (response.status === 404) {
    throw new YeahError('fetch', `no releases found at ${latestUrl}`);
  }
  if (!REDIRECT_STATUSES.has(response.status)) {
    throw new YeahError(
      'fetch',
      `expected redirect from ${latestUrl}, got HTTP ${response.status}`,
    );
  }
  return parseRedirectLocation(latestUrl, response.headers.get('location'));
}

export type UpgradePlanInput = {
  currentVersion: string;
  target: ReleaseVersion;
  tarballUrl: string;
  prefix: string;
  explicitTarget: boolean;
  force: boolean;
};

export type UpgradePlan =
  | {
      kind: 'up-to-date';
      reason: 'same' | 'ahead';
      currentVersion: string;
      target: ReleaseVersion;
      tarballUrl: string;
      prefix: string;
    }
  | {
      kind: 'install';
      direction: 'upgrade' | 'downgrade' | 'reinstall';
      currentVersion: string;
      target: ReleaseVersion;
      tarballUrl: string;
      prefix: string;
    };

export function planUpgrade(input: UpgradePlanInput): UpgradePlan {
  const cmp = compareSemver(input.currentVersion, input.target.version);
  const common = {
    currentVersion: input.currentVersion,
    target: input.target,
    tarballUrl: input.tarballUrl,
    prefix: input.prefix,
  };
  if (cmp === 0 && !input.force) {
    return { ...common, kind: 'up-to-date', reason: 'same' };
  }
  if (cmp > 0 && !input.explicitTarget && !input.force) {
    return { ...common, kind: 'up-to-date', reason: 'ahead' };
  }
  const direction = cmp < 0 ? 'upgrade' : cmp > 0 ? 'downgrade' : 'reinstall';
  return { ...common, kind: 'install', direction };
}

export type UpgradeTarget =
  | { kind: 'latest' }
  | { kind: 'tag'; release: ReleaseVersion };

export type RunNpm = (args: string[], options?: RunOptions) => RunResult;

export type UpgradeContext = {
  packageRoot: string;
  packageName: string;
  target: UpgradeTarget;
  dryRun: boolean;
  force: boolean;
  sink: Sink;
  fetch?: FetchLike;
  runNpm?: RunNpm;
  nodeVersion?: string;
  platform?: NodeJS.Platform;
};

export type UpgradeRun = {
  exitCode: number;
  changed: boolean;
  previousVersion: string;
  targetVersion: string;
};

type InstalledMetadata = {
  version: string;
  shortSha: string | null;
  releaseBaseUrl: string;
};

function defaultRunNpm(args: string[], options?: RunOptions): RunResult {
  return run('npm', args, options);
}

function readShortSha(pkgRoot: string): string | null {
  const marker = readJsonIfExists(path.join(pkgRoot, INSTALLED_FRAMEWORK_MARKER));
  if (typeof marker === 'object' && marker !== null && 'shortSha' in marker) {
    const value = (marker as { shortSha?: unknown }).shortSha;
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function readPackageVersion(pkgRoot: string): { version: string; repository: unknown } {
  const manifest = readJsonIfExists(path.join(pkgRoot, 'package.json'));
  if (typeof manifest !== 'object' || manifest === null) {
    throw new YeahError('internal', `cannot read package.json at ${pkgRoot}`);
  }
  const record = manifest as { version?: unknown; repository?: unknown };
  if (typeof record.version !== 'string') {
    throw new YeahError('internal', `package.json at ${pkgRoot} has no version string`);
  }
  return { version: parseTargetVersion(record.version).version, repository: record.repository };
}

function readInstalledMetadata(pkgRoot: string): InstalledMetadata {
  const { version, repository } = readPackageVersion(pkgRoot);
  return {
    version,
    shortSha: readShortSha(pkgRoot),
    releaseBaseUrl: parseReleaseBaseUrl(repository),
  };
}

function installHint(pkgRoot: string): string {
  try {
    const manifest = readJsonIfExists(path.join(pkgRoot, 'package.json'));
    const repo =
      typeof manifest === 'object' && manifest !== null && 'repository' in manifest
        ? (manifest as { repository?: unknown }).repository
        : undefined;
    const base = parseReleaseBaseUrl(repo);
    return `npm i -g ${base}/releases/latest/download/${STABLE_ASSET_NAME}`;
  } catch {
    return 'npm i -g <release tarball URL>';
  }
}

function assertGlobalLayout(layout: InstallLayout): string {
  switch (layout.kind) {
    case 'global':
      return layout.prefix;
    case 'checkout':
      throw new YeahError(
        'prerequisite',
        `cannot self-upgrade from a git checkout (${layout.packageRoot}); update with git pull, or install globally with: ${installHint(layout.packageRoot)}`,
      );
    case 'npx':
      throw new YeahError(
        'prerequisite',
        `cannot self-upgrade an ephemeral npx run; install globally first with: ${installHint(layout.packageRoot)}`,
      );
    case 'local':
      throw new YeahError(
        'prerequisite',
        `cannot self-upgrade a non-global installation at ${layout.packageRoot}; install globally with: ${installHint(layout.packageRoot)}`,
      );
    default: {
      const _exhaustive: never = layout;
      throw new YeahError('internal', `unexpected layout: ${String(_exhaustive)}`);
    }
  }
}

function checkNpmAvailable(runNpm: RunNpm): void {
  try {
    const probe = runNpm(['--version']);
    if (probe.code === 0) return;
  } catch {
    // Handled below as a missing prerequisite.
  }
  throw new YeahError('prerequisite', 'npm is required for upgrade and was not found on PATH');
}

function formatVersion(version: string, shortSha: string | null): string {
  return shortSha === null ? version : `${version} (${shortSha})`;
}

function applyNpmUpgrade(runNpm: RunNpm, plan: Extract<UpgradePlan, { kind: 'install' }>): void {
  const args = [
    'i',
    '-g',
    '--prefix',
    plan.prefix,
    '--no-audit',
    '--no-fund',
    '--prefer-online',
    plan.tarballUrl,
  ];
  const result = runNpm(args, { env: { npm_config_update_notifier: 'false' } });
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n').slice(-3).join(' | ');
    throw new YeahError('apply', `npm upgrade failed: ${detail || `exit ${result.code}`}`);
  }
}

function verifyInstalled(pkgRoot: string, expectedVersion: string): { version: string; shortSha: string | null } {
  const { version } = readPackageVersion(pkgRoot);
  if (version !== expectedVersion) {
    throw new YeahError(
      'apply',
      `expected installed version ${expectedVersion} after npm install, found ${version}`,
    );
  }
  return { version, shortSha: readShortSha(pkgRoot) };
}

export async function runUpgrade(context: UpgradeContext): Promise<UpgradeRun> {
  checkNodeFloor(context.nodeVersion ?? process.versions.node, context.sink);
  const layout = detectInstallLayout(context.packageRoot, context.packageName, context.platform);
  const prefix = assertGlobalLayout(layout);
  const current = readInstalledMetadata(layout.packageRoot);
  const runNpm = context.runNpm ?? defaultRunNpm;
  checkNpmAvailable(runNpm);

  const target =
    context.target.kind === 'tag'
      ? context.target.release
      : await resolveLatestRelease(current.releaseBaseUrl, context.fetch);
  const tarballUrl = tarballUrlFor(current.releaseBaseUrl, target.tag);
  const plan = planUpgrade({
    currentVersion: current.version,
    target,
    tarballUrl,
    prefix,
    explicitTarget: context.target.kind === 'tag',
    force: context.force,
  });

  context.sink(`yeah upgrade${context.dryRun ? ' --dry-run' : ''}`);
  context.sink(`current: ${formatVersion(current.version, current.shortSha)}`);
  context.sink(`target:  ${plan.target.version} (${plan.target.tag})`);

  if (plan.kind === 'up-to-date') {
    const detail =
      plan.reason === 'same'
        ? `upgrade: already up to date (${plan.currentVersion})`
        : `upgrade: already ahead of latest release (current ${plan.currentVersion}, latest ${plan.target.version}); pass --to ${plan.target.tag} or --force to reinstall`;
    context.sink(detail);
    return { exitCode: 0, changed: false, previousVersion: current.version, targetVersion: plan.target.version };
  }

  context.sink(`source:  ${plan.tarballUrl}`);
  context.sink(`prefix:  ${plan.prefix}`);
  if (context.dryRun) {
    context.sink(
      `dry-run: would ${plan.direction} ${plan.currentVersion} -> ${plan.target.version} (no changes written)`,
    );
    return { exitCode: 0, changed: false, previousVersion: current.version, targetVersion: plan.target.version };
  }

  applyNpmUpgrade(runNpm, plan);
  const verified = verifyInstalled(layout.packageRoot, plan.target.version);
  context.sink(
    `upgrade: ${plan.direction} complete ${plan.currentVersion} -> ${formatVersion(verified.version, verified.shortSha)}`,
  );
  context.sink("note: to update a repository's framework files, run `yeah diff` and `yeah init` inside it");
  return { exitCode: 0, changed: true, previousVersion: current.version, targetVersion: verified.version };
}
