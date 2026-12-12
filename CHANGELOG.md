# Changelog

## [0.3.0](https://github.com/dimbrici/black-museum/compare/v0.2.0...v0.3.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* rename the harness to black-museum and the yeah CLI to bm ([#62](https://github.com/dimbrici/black-museum/issues/62))

### Features

* **pi-extensions:** add ledger_update, the Orchestrator's only ledger writer ([#26](https://github.com/dimbrici/black-museum/issues/26)) ([378a198](https://github.com/dimbrici/black-museum/commit/378a1988eb6e8fade535d4b40b2d433f677a0901))
* **pi-extensions:** let a ledger correction name the section it supersedes ([#59](https://github.com/dimbrici/black-museum/issues/59)) ([5df19dd](https://github.com/dimbrici/black-museum/commit/5df19dd949c04e88abeeab97433cf2e0eea9da0d))
* rename the harness to black-museum and the yeah CLI to bm ([#62](https://github.com/dimbrici/black-museum/issues/62)) ([5a96741](https://github.com/dimbrici/black-museum/commit/5a967415618c6185a3d68d76e377f1165dd3433d))


### Bug Fixes

* **orch:** a failed herdr agent list kills no relays in orch_sweep ([#54](https://github.com/dimbrici/black-museum/issues/54)) ([77f95d1](https://github.com/dimbrici/black-museum/commit/77f95d110f9b371980e4cf1378d3fea2010557d3))
* **relay:** treat a herdr timeout as unknown, not gone; four more gaps ([#31](https://github.com/dimbrici/black-museum/issues/31)) ([2b7571a](https://github.com/dimbrici/black-museum/commit/2b7571afd850a5a69a8c1f524ca048b311f7427c))

## [0.2.0](https://github.com/dimbrici/yet-another-harness/compare/v0.1.0...v0.2.0) (2026-12-11)


### Features

* **checks:** reject AI credit and co-author trailers ([#27](https://github.com/dimbrici/yet-another-harness/issues/27)) ([f501382](https://github.com/dimbrici/yet-another-harness/commit/f50138279c222f727d41af1313c99f40bddea4c8))
* **checks:** remove footer lines from the PR body before checking it ([#43](https://github.com/dimbrici/yet-another-harness/issues/43)) ([5508eb9](https://github.com/dimbrici/yet-another-harness/commit/5508eb97a78793a480802e8c834ece572f24ce2c))
* **checks:** require Conventional Commit prefixes on branch names ([#46](https://github.com/dimbrici/yet-another-harness/issues/46)) ([e632d41](https://github.com/dimbrici/yet-another-harness/commit/e632d4195e28e94cf70616558a6d59409cbe5a71))
* **relay:** the worker's turn end completes the lane, waits are bounded ([#23](https://github.com/dimbrici/yet-another-harness/issues/23)) ([afb3720](https://github.com/dimbrici/yet-another-harness/commit/afb37207148962d521fe6572a51871a8adaab787))
* **skills:** extract house-rules from the orchestrator rulebook ([#37](https://github.com/dimbrici/yet-another-harness/issues/37)) ([9403796](https://github.com/dimbrici/yet-another-harness/commit/940379686a57cd55e8dac1c389e9696e3f738826))
* **skills:** merge the portable skills, add measure-code and sketch-design ([#33](https://github.com/dimbrici/yet-another-harness/issues/33)) ([153297d](https://github.com/dimbrici/yet-another-harness/commit/153297d95e4a648e60694eda63d97be69917a480))
* **skills:** port the workflows to settle-question and deliver-task ([#41](https://github.com/dimbrici/yet-another-harness/issues/41)) ([1484764](https://github.com/dimbrici/yet-another-harness/commit/1484764484860f6c4ae0358d00600ea2968a2ef8))
* **trial-runner:** pi skill trials on Harbor, isolated and graded ([#32](https://github.com/dimbrici/yet-another-harness/issues/32)) ([262fc4c](https://github.com/dimbrici/yet-another-harness/commit/262fc4cd6d062c22dad3e56fd52f0f6a50a1caaa))
* **write-pr:** lead with the problem and draw the structure ([#39](https://github.com/dimbrici/yet-another-harness/issues/39)) ([bf5bf4b](https://github.com/dimbrici/yet-another-harness/commit/bf5bf4bdc35784374dcecc96f861ff2f82c2f4eb))
* **yeah:** add self-upgrade verb ([#49](https://github.com/dimbrici/yet-another-harness/issues/49)) ([6455d02](https://github.com/dimbrici/yet-another-harness/commit/6455d0267d3d1f6972e4f005b5829bada2e4344d))


### Bug Fixes

* **checks:** leave the generated changelog out of markdownlint ([#29](https://github.com/dimbrici/yet-another-harness/issues/29)) ([6090497](https://github.com/dimbrici/yet-another-harness/commit/6090497113d106a60401c60ae6f2127b93627b00))

## 0.1.0 (2026-12-03)


### Features

* **framework:** add the pr-authoring skill ([#25](https://github.com/dimbrici/yet-another-harness/issues/25)) ([7098405](https://github.com/dimbrici/yet-another-harness/commit/7098405ca178b99aeabe2b5c3a5ad76bb03148a5))
* **yeah:** ship the CLI as the @dimbrici/yeah package, released by release-please ([#17](https://github.com/dimbrici/yet-another-harness/issues/17)) ([e8728d4](https://github.com/dimbrici/yet-another-harness/commit/e8728d43d5af595dd184f6b097c8f7497f1fe32a))
