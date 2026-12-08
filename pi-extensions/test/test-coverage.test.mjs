// Every test file in the repository must be run by some automatic runner: a pre-push hook
// in .pre-commit-config.yaml (which CI also runs) or the package's `npm test` (the yeah CI job).
// A suite that nothing runs rots silently, which is how tools/trial-runner went unchecked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');

const TEST_FILE = /(\.test\.(mjs|js|ts)$)|((^|\/)test_[^/]*\.py$)/;

// Task tests run inside a trial's verifier container against an agent's solution, never
// against the repository, so no repository runner can or should run them.
const NOT_REPO_TESTS = [
  /^tools\/trial-runner\/task-template\/tests\//,
  /^tools\/trial-runner\/tasks\/[^/]+\/tests\//,
];

function trackedTestFiles() {
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((path) => TEST_FILE.test(path) && !NOT_REPO_TESTS.some((re) => re.test(path)));
}

// Path arguments named in the runners' commands: a glob such as dir/*.test.ts, or a
// directory that pytest collects.
function runnerTargets() {
  const commands = read('.pre-commit-config.yaml') + '\n' + JSON.parse(read('package.json')).scripts.test;
  return commands
    .split(/[\s'"]+/)
    .filter((token) => /^(pi-extensions|tools)\//.test(token));
}

function covers(target, path) {
  if (!target.includes('*')) return path.startsWith(target.replace(/\/?$/, '/'));
  const pattern = target
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${pattern}$`).test(path);
}

test('every repository test file is run by a pre-push hook or npm test', () => {
  const targets = runnerTargets();
  const orphans = trackedTestFiles().filter((path) => !targets.some((t) => covers(t, path)));
  assert.deepEqual(orphans, [], `test files no runner runs: ${orphans.join(', ')}`);
});

test('the coverage check itself sees the suites it guards', () => {
  const files = trackedTestFiles();
  assert.ok(files.some((p) => p.startsWith('pi-extensions/test/')));
  assert.ok(files.some((p) => p.startsWith('tools/yeah/test/')));
  assert.ok(files.some((p) => p.startsWith('tools/trial-runner/verdict/')));
  assert.ok(!files.some((p) => p.includes('/tasks/')), 'task tests are not repository tests');
});
