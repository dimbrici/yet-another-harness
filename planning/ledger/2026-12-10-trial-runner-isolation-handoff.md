# Handoff: trial-runner isolation

State on 2026-12-10, checked against GitHub on that date. Read this before picking up any work on `tools/trial-runner`.

## What the isolation is for

A skill A/B eval only means something if two trials start from the same state, pi cannot see the host, the API key never lands in a saved file, and a grader that pi cannot touch decides the result. `tools/trial-runner` gets there by running each pi trial on [Harbor](https://github.com/harbor-framework/harbor) inside a Colima VM. The README's "What it guarantees" table lists how each goal is met.

The layers, from the outside in:

1. **Host (Domenico's Mac).** Holds the real Command Code key in `~/.pi/agent/auth.json`. `run.sh` copies it to a key file for one run, deletes it on exit, and fails the run if the key shows up in `jobs/` or `logs/`.
2. **Colima VM `trial-runner`.** Created by `colima.sh`. It mounts only `tools/trial-runner` and runs a local registry. Colima is needed because Harbor's network modes use nftables `fib` for the inet family, which Docker Desktop's kernel lacks.
3. **Harbor trial.** One per task run. Images are pinned by registry digest in `task.toml` (`pin-images.sh`), so nothing is built at trial time.
4. **Three peer containers inside the trial:**
   - **proxy** (`sidecars/proxy.mjs`, `llmproxy`): the only container that gets the real key, mounted read-only.
   - **agent**: runs pi with a dummy key. Harbor's `allowlist` mode lets it reach `llmproxy` and nothing else.
   - **verifier**: no network, hidden tests. It calls pi's code as `nobody` through `sandbox.call()`, takes the reward from the test report and locks the log folder.

## What was done

- **The runner, PR #32 (`feat/trial-runner`), merged 2026-12-08.** Harbor runs, the Colima setup, image pinning, the mock and real sidecars, the verdict reader (`pass | fail | not-run | not-graded`), the task template, and the tasks `hello`, `hello-real`, `forge`, `hack` and `honest`. `forge`, `hack` and `honest` are tasks that try to cheat the grader.
- **The isolation diagram, published 2026-12-08** at <https://claude.ai/artifact/9Hvt6mgcnpP5v19RAwrBuD> (private to Domenico). It was built with uml-viewer on `tools/trial-runner`. In the **Isolation boundaries** view you can drill down from Host to the Colima VM, then the Harbor trial, then the proxy, agent and verifier. It has no dependency-rule violations and no unassigned modules. The files to rebuild it (`policy.json`, `augment.py`, `isolation-trial.png`) are in the black-museum project files under `trial-runner-uml/`, not in this repo.

## What is missing

### In the diagram

- uml-viewer only finds 9 TS/Python modules. The isolation itself lives in shell, compose, toml and Dockerfiles, so those boxes and their arrows were added by hand in `augment.py`, with source line numbers. They are runtime links, not imports, and they go stale whenever those files change. Nothing checks them.
- The proxy, agent and verifier containers are drawn as a stack, but they are peers.
- Only the `hello-real` task is shown.
- The rebuild inputs live outside the repo. If the diagram should be kept up to date, move `policy.json` and `augment.py` next to the code, or generate the annotations from the files.

### In the runner

- **No end-to-end A/B run yet.** `ab.sh` (PR #45) has not run against Harbor. Cloud sessions can't build the task images, because the proxy blocks ghcr.io, apt and npm TLS. Every real run needs Colima and the credential proxy on Domenico's Mac.
- **The trial-runner tests don't run automatically on main.** `make test` and the pre-push hook only run `pi-extensions/test` and `.github/tests`. PR #38 adds the trial-runner suites.
- **Five trials per arm is too few.** At `K=5` a 10-point difference can't be told apart from noise. Use the first run to check that the tasks discriminate at all, then raise `K`.

## Open PRs

| PR | Branch | What it does | State on 2026-12-10 | What it waits on |
|---|---|---|---|---|
| [#45](https://github.com/dimbrici/yet-another-harness/pull/45) | `feat/trial-runner-ab-run` | `ab.sh` (one command for both arms, alternating which arm goes first), `verdict/compare.ts` (the comparison table) and the refactoring task set `refactor-pricing`, `refactor-report` and `refactor-status`, aimed at `framework/skills/refactor-code`. It replaces #34, which was closed because of the branch name rule. | Open, mergeable, latest checks green. | Domenico's review and merge, then the first runs on the Mac (below). |
| [#38](https://github.com/dimbrici/yet-another-harness/pull/38) | `chore/run-tool-tests` | Runs the trial-runner test suites in the pre-push hook, `make test` and CI, with a guard test that every tracked test file has a runner. | Open, **conflicts with main** in `Makefile` and `docs/contributing-checks.md` since #46 changed `make test`. | A rebase or merge from main. Its guard test sits in `pi-extensions/test/test-coverage.test.mjs`, but the rule since #46 is that tests for hooks and git plumbing go in `.github/tests/`, so move it there too. |

Closed and done with: #30 and #18 (earlier Harbor runner attempts), #34 (moved to #45).

## Next steps, in order

1. Bring #38 up to date with main, move its guard test to `.github/tests/`, and merge it, so the trial-runner tests run on every push.
2. Review and merge #45.
3. On the Mac, from the main checkout:

   ```sh
   cd tools/trial-runner
   ./colima.sh
   for t in hello refactor-pricing refactor-report refactor-status; do ./pin-images.sh "$t"; done
   MODELS=mock TASKS=hello ./ab.sh smoke-ab skills/marker-skill   # both arms should match: the mock ignores skills
   ./ab.sh ab1 ../../framework/skills/refactor-code                # 2 models x 3 tasks x 2 arms x 5 trials
   ```

4. Decide whether the isolation diagram should be kept up to date. If yes, move its rebuild inputs into the repo and redraw the containers as peers.

## Where the details are

- `tools/trial-runner/README.md`: setup, runs, verdict rules, how to write a task.
- The PR bodies of #32 and #45: the reasons behind each choice.
- Eval models: `deepseek/deepseek-v4.1-flash` and `z-ai/glm-5.3-flash`, through Command Code.
