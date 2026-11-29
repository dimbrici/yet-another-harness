// P3 tests: the write half. Most cases drive the real CLI, because the acceptance
// rows are stated as `install` runs; the guard and refusal cases call `apply`
// directly with a hand-made plan, which the CLI cannot produce.

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { apply } from '../apply.ts';
import { TABLE_VERSION } from '../map.ts';
import type { Plan } from '../plan.ts';
import { materialize, resolveRef } from '../source.ts';
import { YeahError } from '../util.ts';
import {
  FIXTURE_TREE,
  PRODUCED_FILES,
  checkArgs,
  cleanup,
  cliEnv,
  commitChange,
  diffHashes,
  hashTree,
  installArgs,
  makeHome,
  makeProject,
  makeRemote,
  runCli,
  seedProduced,
  tempDir,
} from './fixture.ts';

const FRAMEWORK_HOME = '.pi/agent/orch/framework';
const ORCH = path.join(FRAMEWORK_HOME, '.planning/orch');

// The complete content table a full install must produce, as home-relative paths.
const EXPECTED_INSTALL = [
  `${ORCH}/agents/executor.md`,
  `${ORCH}/agents/orchestrator-routing.yaml`,
  `${ORCH}/agents/orchestrator.md`,
  `${ORCH}/agents/routing_lookup.py`,
  `${ORCH}/agents/start-agent.sh`,
  `${ORCH}/relay-lib.sh`,
  `${ORCH}/relay-template.sh`,
  `${ORCH}/skills/brainstorming/SKILL.md`,
  `${ORCH}/workflows/make-plan.md`,
  `${ORCH}/workflows/templates/task.md`,
  '.pi/agent/extensions/alpha/index.ts',
  '.pi/agent/extensions/beta/index.ts',
];

test('install: writes exactly the owned content table, byte for byte, with the exec bit', () => {
  const root = tempDir('apply-table');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);

    const run = runCli([...installArgs(fx, home, project), '--allow-extensions-root'], env);
    assert.equal(run.code, 0, `install exit ${run.code}: ${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /install: complete sha=[0-9a-f]{12}/);

    const installed = [...hashTree(home).keys()].filter((rel) => !rel.endsWith('/'));
    assert.deepEqual(installed.sort(), [...EXPECTED_INSTALL].sort());

    for (const [source, fixture] of Object.entries(FIXTURE_TREE)) {
      if (source === 'framework/workflows/notes.txt' || source.startsWith('docs/') || source === 'README.md') continue;
      if (source.includes('/legacy/')) continue;
      // Match the whole tail below the payload's own base directory, never just the
      // basename: two extensions both end in `index.ts`. The helpers land under a
      // different destination directory per file, so they match on their basename.
      const tail = source.startsWith('framework/helpers/')
        ? path.basename(source)
        : source.replace(/^(framework|pi-extensions)\//, '');
      const rel = installed.find((candidate) => candidate.endsWith(`/${tail}`));
      assert.notEqual(rel, undefined, `${source} is installed`);
      assert.equal(fs.readFileSync(path.join(home, rel as string), 'utf8'), fixture.content, `${source} content`);
    }

    const startAgent = fs.statSync(path.join(home, ORCH, 'agents/start-agent.sh'));
    assert.notEqual(startAgent.mode & 0o111, 0, 'start-agent.sh stays executable');
    for (const rel of installed) {
      if (!rel.endsWith('.sh')) continue;
      assert.notEqual(fs.statSync(path.join(home, rel)).mode & 0o111, 0, `${rel} is executable`);
    }
    // Nothing was written into the consumer project by an install.
    assert.deepEqual(diffHashes(new Map(), hashTree(project)), []);
  } finally {
    cleanup(root);
  }
});

test('install: a second identical run changes no file in the home or the project', () => {
  const root = tempDir('apply-second');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const args = [...installArgs(fx, home, project), '--allow-extensions-root'];

    const first = runCli(args, env);
    assert.equal(first.code, 0, first.stdout);
    seedProduced(project);
    const homeBefore = hashTree(home);
    const projectBefore = hashTree(project);

    const second = runCli(args, env);
    assert.equal(second.code, 0, second.stdout);
    assert.match(second.stdout, /install: no changes/);
    assert.deepEqual(diffHashes(homeBefore, hashTree(home)), []);
    assert.deepEqual(diffHashes(projectBefore, hashTree(project)), []);
  } finally {
    cleanup(root);
  }
});

test('install: a modified destination is replaced inside the owned root and named in the report', () => {
  const root = tempDir('apply-modified');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const args = [...installArgs(fx, home, project), '--allow-extensions-root'];
    assert.equal(runCli(args, env).code, 0);

    const target = path.join(home, ORCH, 'skills/brainstorming/SKILL.md');
    fs.writeFileSync(target, '# locally edited\n');
    fs.writeFileSync(path.join(home, ORCH, 'agents/stray.md'), '# not ours\n');

    const run = runCli(args, env);
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /skills: replaced /);
    assert.match(run.stdout, /replaced: brainstorming\/SKILL\.md/);
    assert.match(run.stdout, /removed: stray\.md/);
    assert.equal(fs.readFileSync(target, 'utf8'), '# brainstorming\n');
    assert.equal(fs.existsSync(path.join(home, ORCH, 'agents/stray.md')), false);
  } finally {
    cleanup(root);
  }
});

test('install: produced markdown in all six protected paths survives in the home and in the project', () => {
  const root = tempDir('apply-protected');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const homeSpace = path.join(home, FRAMEWORK_HOME);
    const ownedFile = path.join(home, ORCH, 'agents/orchestrator.md');
    const installRun = [...installArgs(fx, home, project), '--allow-extensions-root'];

    // Install first: the owned roots must exist before the records can sit inside
    // them, and the second run is the one that replaces a root around them.
    const first = runCli(installRun, env);
    assert.equal(first.code, 0, first.stdout);

    const seededHome = [...seedProduced(homeSpace), ownedFile];
    const seededProject = seedProduced(project);

    // Make the run write: modify an owned file so a replace happens around the records.
    fs.writeFileSync(ownedFile, '# local edit\n');

    const before = new Map<string, string>();
    for (const abs of [...seededHome, ...seededProject]) {
      if (!fs.existsSync(abs)) continue;
      before.set(abs, fs.readFileSync(abs, 'utf8'));
    }
    assert.equal(before.size, 1 + 6 + 6);

    const run = runCli(installRun, env);
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /replaced: orchestrator\.md/);

    for (const [abs, content] of before) {
      if (abs.endsWith('agents/orchestrator.md')) continue;
      assert.ok(fs.existsSync(abs), `${abs} still exists`);
      assert.equal(fs.readFileSync(abs, 'utf8'), content, `${abs} unchanged`);
    }
    // A check after the install still passes, with the records in place.
    const check = runCli([...checkArgs(fx, home, project), '--allow-extensions-root'], env);
    assert.equal(check.code, 0, check.stdout);
    for (const [abs, content] of before) {
      if (abs.endsWith('agents/orchestrator.md')) continue;
      assert.equal(fs.readFileSync(abs, 'utf8'), content, `${abs} unchanged after check`);
    }
  } finally {
    cleanup(root);
  }
});

test('install: the seed is written only when absent, and space-edited content is never replaced', () => {
  const root = tempDir('apply-seed');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const args = [...installArgs(fx, home, project), '--allow-extensions-root'];
    const seed = path.join(home, ORCH, 'agents/orchestrator-routing.yaml');

    const first = runCli(args, env);
    assert.equal(first.code, 0, first.stdout);
    assert.match(first.stdout, new RegExp(`seed routing: written .*orchestrator-routing\\.yaml`));
    assert.equal(fs.readFileSync(seed, 'utf8'), 'roles:\n  planner: {}\n');

    // Space edits the seed, and another owned file drifts: the agents root is
    // replaced, the seed keeps the human's content.
    fs.writeFileSync(seed, 'roles:\n  planner: {model: hand-edited}\n');
    fs.writeFileSync(path.join(home, ORCH, 'agents/orchestrator.md'), '# drift\n');
    const second = runCli(args, env);
    assert.equal(second.code, 0, second.stdout);
    assert.match(second.stdout, /agents: replaced /);
    assert.equal(fs.readFileSync(seed, 'utf8'), 'roles:\n  planner: {model: hand-edited}\n');

    // Deleted seed is restored on the next writing run.
    fs.rmSync(seed);
    fs.writeFileSync(path.join(home, ORCH, 'agents/orchestrator.md'), '# drift again\n');
    const third = runCli(args, env);
    assert.equal(third.code, 0, third.stdout);
    assert.match(third.stdout, /seed routing: written /);
    assert.equal(fs.readFileSync(seed, 'utf8'), 'roles:\n  planner: {}\n');

    // A clean run therefore has nothing to do.
    const fourth = runCli(args, env);
    assert.equal(fourth.code, 0, fourth.stdout);
    assert.match(fourth.stdout, /install: no changes/);
  } finally {
    cleanup(root);
  }
});

test('install: an aborted fetch writes nothing and leaves no staging residue', () => {
  const root = tempDir('apply-fault-fetch');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    // A private TMPDIR: staging is created under os.tmpdir(), and the shared one is
    // also used by the other test files that run concurrently, which made the
    // residue comparison see their staging dirs.
    const tmp = path.join(root, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const env = cliEnv(home, { TMPDIR: tmp });
    seedProduced(project);
    const homeBefore = hashTree(home);
    const projectBefore = hashTree(project);

    const run = runCli([...installArgs(fx, home, project), '--fault', 'before-checkout'], env);
    assert.equal(run.code, 2, `expected a fetch exit, got ${run.code}: ${run.stdout}`);
    // The sha is reported in the header; the failure line names the class and where it stopped.
    assert.match(run.stdout, /^sha=[0-9a-f]{12} \([0-9a-f]{40}\)$/m);
    assert.match(run.stdout, /^error \(fetch\): /m);
    assert.match(run.stdout, /fault injection/);

    assert.deepEqual(diffHashes(homeBefore, hashTree(home)), []);
    assert.deepEqual(diffHashes(projectBefore, hashTree(project)), []);
    const stagingAfter = fs.readdirSync(tmp).filter((name) => name.startsWith('yeah-stage-'));
    assert.deepEqual(stagingAfter, [], 'no staging directory is left behind');
    assert.deepEqual(
      [...hashTree(home).keys()].filter((rel) => rel.includes('.yeah-stage-')),
      [],
      'no staging directory inside the home',
    );
  } finally {
    cleanup(root);
  }
});

test('install: an aborted swap restores every swapped root and keeps the .old copies', () => {
  const root = tempDir('apply-fault-swap');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    assert.equal(runCli([...installArgs(fx, home, project), '--allow-extensions-root'], env).code, 0);

    const agentsDir = path.join(home, ORCH, 'agents');
    const workflowsDir = path.join(home, ORCH, 'workflows');
    fs.writeFileSync(path.join(agentsDir, 'orchestrator.md'), '# edited agents\n');
    fs.writeFileSync(path.join(workflowsDir, 'make-plan.md'), '# edited workflows\n');
    const agentsBefore = hashTree(agentsDir);
    const workflowsBefore = hashTree(workflowsDir);
    const homeBefore = hashTree(home);

    // Order in the table puts agents before workflows: swap agents, then abort.
    const run = runCli([...installArgs(fx, home, project), '--fault', 'after-root:agents'], env);
    assert.equal(run.code, 7, `expected an apply exit, got ${run.code}: ${run.stdout}`);
    assert.match(run.stdout, /error \(apply\)/);
    assert.match(run.stdout, /\.old copies are kept/);

    assert.deepEqual(diffHashes(agentsBefore, hashTree(agentsDir)), [], 'the swapped root is back to its pre-run state');
    assert.deepEqual(diffHashes(workflowsBefore, hashTree(workflowsDir)), []);
    assert.equal(fs.readFileSync(path.join(agentsDir, 'orchestrator.md'), 'utf8'), '# edited agents\n');
    assert.equal(fs.readFileSync(path.join(workflowsDir, 'make-plan.md'), 'utf8'), '# edited workflows\n');

    const oldAgents = path.join(home, ORCH, 'agents.old');
    assert.ok(fs.existsSync(oldAgents), `${oldAgents} holds the pre-run state`);
    assert.deepEqual(diffHashes(agentsBefore, hashTree(oldAgents)), []);
    assert.deepEqual([...homeBefore.keys()].filter((rel) => rel.includes('.yeah-stage-')), []);
  } finally {
    cleanup(root);
  }
});

test('install: the record is written once per change and holds the sha and the table version', () => {
  const root = tempDir('apply-record');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const args = [
      'install',
      '--remote',
      fx.bare,
      '--ref',
      'main',
      '--home',
      home,
      '--project',
      project,
      '--identity',
      'recorded',
      '--allow-extensions-root',
    ];

    const first = runCli(args, env);
    assert.equal(first.code, 0, first.stdout);
    const recordPath = path.join(home, ORCH, 'install-record.json');
    assert.match(first.stdout, new RegExp(`record: ${recordPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const record = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Record<string, unknown>;
    assert.equal(record.sha, fx.sha);
    assert.equal(record.tableVersion, TABLE_VERSION);
    assert.match(String(record.shortSha), /^[0-9a-f]{12}$/);
    assert.equal(typeof record.installedAt, 'string');

    const recordHash = hashTree(path.dirname(recordPath)).get('install-record.json');
    const second = runCli(args, env);
    assert.equal(second.code, 0, second.stdout);
    assert.match(second.stdout, /install: no changes/);
    assert.equal(hashTree(path.dirname(recordPath)).get('install-record.json'), recordHash, 'record untouched');

    // Under the recorded identity a moved ref does not change what installs: the
    // record still names the installed sha.
    const nextSha = commitChange(fx, 'framework/agents/orchestrator.md', '# orchestrator v2\n');
    assert.notEqual(nextSha, record.sha, 'the fixture remote moved');
    const moved = runCli(args, env);
    assert.equal(moved.code, 0, moved.stdout);
    assert.match(moved.stdout, /install: no changes/);

    // A hand-edited owned file is a change: it is replaced, the record is rewritten
    // for it with the same recorded sha, and --keep-old leaves the .old copy.
    fs.writeFileSync(path.join(home, ORCH, 'agents/orchestrator.md'), '# local edit\n');
    const third = runCli([...args, '--keep-old'], env);
    assert.equal(third.code, 0, third.stdout);
    assert.match(third.stdout, /agents: replaced /);
    const updated = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Record<string, unknown>;
    assert.equal(updated.sha, record.sha);
    assert.ok(fs.existsSync(path.join(home, ORCH, 'agents.old')), '--keep-old leaves the .old copy');
    assert.equal(fs.readFileSync(path.join(home, ORCH, 'agents.old', 'orchestrator.md'), 'utf8'), '# local edit\n');
  } finally {
    cleanup(root);
  }
});

test('install: a lost exec bit on an owned file is repaired, not reported as no change', () => {
  const root = tempDir('apply-mode');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const env = cliEnv(home);
    const args = [...installArgs(fx, home, project), '--allow-extensions-root'];
    assert.equal(runCli(args, env).code, 0);

    const relay = path.join(home, ORCH, 'relay-lib.sh');
    assert.notEqual(fs.statSync(relay).mode & 0o111, 0, 'start state is executable');
    fs.chmodSync(relay, 0o644);

    const run = runCli(args, env);
    assert.equal(run.code, 0, run.stdout);
    assert.match(run.stdout, /file relay-lib: written /);
    assert.notEqual(fs.statSync(relay).mode & 0o111, 0, 'the exec bit is back');

    const check = runCli([...checkArgs(fx, home, project), '--allow-extensions-root'], env);
    assert.equal(check.code, 0, `a repaired file must check clean: ${check.stdout}`);
  } finally {
    cleanup(root);
  }
});

test('apply: the protected-path guard refuses a hand-made plan before any write', () => {
  const root = tempDir('apply-guard');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const scratch = path.join(root, 'scratch');
    fs.mkdirSync(scratch, { recursive: true });
    const payload = materialize(resolveRef(fx.bare, 'main'), path.join(root, 'stage'), { workRoot: scratch });

    const protectedDest = path.join(home, FRAMEWORK_HOME, '.planning/ledger');
    const plan: Plan = {
      kind: 'replace',
      actions: [
        {
          kind: 'replace-root',
          rootId: 'agents',
          destAbs: protectedDest,
          added: [],
          changed: [],
          modeChanged: [],
          removed: [],
        },
      ],
      blocked: [],
      notes: [],
      exitCode: 0,
    };
    const homeBefore = hashTree(home);
    assert.throws(
      () => apply(plan, payload, { home, project, identity: 'current-ref' }),
      (error: unknown) => error instanceof YeahError && error.kind === 'guard',
    );
    assert.deepEqual(diffHashes(homeBefore, hashTree(home)), [], 'the guard fires before the first write');
  } finally {
    cleanup(root);
  }
});

test('apply: a blocked plan is refused rather than partially executed', () => {
  const root = tempDir('apply-blocked');
  try {
    const fx = makeRemote(path.join(root, 'src'));
    const home = makeHome(root);
    const project = makeProject(root);
    const scratch = path.join(root, 'scratch');
    fs.mkdirSync(scratch, { recursive: true });
    const payload = materialize(resolveRef(fx.bare, 'main'), path.join(root, 'stage'), { workRoot: scratch });
    const plan: Plan = {
      kind: 'blocked',
      actions: [],
      blocked: [{ kind: 'foreign', detail: 'foreign file', exitCode: 5 }],
      notes: [],
      exitCode: 5,
    };
    assert.throws(
      () => apply(plan, payload, { home, project, identity: 'current-ref' }),
      (error: unknown) => error instanceof YeahError && error.kind === 'apply',
    );
    assert.equal(fs.existsSync(path.join(home, FRAMEWORK_HOME)), false);
  } finally {
    cleanup(root);
  }
});

void PRODUCED_FILES;
