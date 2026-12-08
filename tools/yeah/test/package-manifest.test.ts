// Package manifest checks for the published @dimbrici/yeah package.
//
// Fast and offline: these tests read package.json, the LICENSE file and the CI
// workflow as text and assert the publishing contract. They run no build, no pack
// and no network, so a manifest drift fails in the normal suite before a release.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { NODE_FLOOR } from '../repo.ts';
import { REPO_ROOT } from './fixture.ts';

type Manifest = {
  name: string;
  type: string;
  license: string;
  bin: Record<string, string>;
  engines: { node: string };
  scripts: { build: string };
  publishConfig: { access: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  bundleDependencies?: unknown;
};

const pkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
) as Manifest;

test('manifest: the published CLI has no runtime dependencies', () => {
  // The published CLI is one bundled file with no runtime dependencies.
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'bundleDependencies',
  ] as const) {
    const value = pkg[field];
    assert.ok(
      value === undefined || (typeof value === 'object' && value !== null && Object.keys(value).length === 0),
      `package.json ${field} must be undefined or empty, found ${JSON.stringify(value)}`,
    );
  }
});

test('manifest: MIT license with a LICENSE file at the repository root', () => {
  assert.equal(pkg.license, 'MIT');
  const licensePath = path.join(REPO_ROOT, 'LICENSE');
  assert.ok(fs.existsSync(licensePath), 'LICENSE must exist at the repository root');
  assert.ok(fs.readFileSync(licensePath, 'utf8').startsWith('MIT License'));
});

test('manifest: name, bin and module type', () => {
  assert.equal(pkg.name, '@dimbrici/yeah');
  assert.deepEqual(pkg.bin, { yeah: 'dist/yeah.js' });
  assert.equal(pkg.type, 'module');
});

test('manifest: the Node floor agrees across engines, build target and CI matrix', () => {
  assert.equal(pkg.engines.node, `>=${NODE_FLOOR}`);
  assert.ok(
    pkg.scripts.build.includes(`--target=node${NODE_FLOOR}`),
    `build script must target node${NODE_FLOOR}`,
  );
  const checks = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'checks.yml'), 'utf8');
  // Commented-out lines are not part of the matrix.
  const live = checks
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  const matrix = live.match(/^\s*node:\s*\[([^\]]*)\]/m);
  assert.ok(matrix, 'checks.yml declares a node matrix list');
  const versions = matrix[1].split(',').map((item) => Number(item.trim()));
  assert.ok(
    versions.every((version) => !Number.isNaN(version)),
    `checks.yml node matrix must list numeric versions, found ${matrix[1]}`,
  );
  assert.equal(Math.min(...versions), NODE_FLOOR, 'the CI matrix tests the Node floor');
});

test('manifest: publishes publicly without pinning provenance here', () => {
  assert.equal(pkg.publishConfig.access, 'public');
  assert.ok(!('provenance' in pkg.publishConfig), 'provenance belongs to the release workflow flag');
});
