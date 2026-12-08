# Thin wrappers so nobody has to remember paths or flags. pre-commit must be installed
# once (see docs/contributing-checks.md); how it was installed does not matter here.
.DEFAULT_GOAL := checks
.PHONY: checks checks-full fix test hooks

## Every hook on every file: hygiene, privacy, shellcheck, ruff, markdownlint.
checks:
	pre-commit run --all-files

## Everything: every hook, then the pre-push stage, which runs the test suite.
checks-full:
	pre-commit run --all-files
	pre-commit run --all-files --hook-stage pre-push

## Repair trailing whitespace and missing final newlines: the same hooks, autofix on.
fix:
	pre-commit run --all-files

## Every test suite: the pre-push hooks (extension, trial-runner verdict and grader suites),
## then the yeah CLI suite, whose pack test needs the esbuild devDependency from `npm ci`.
test:
	pre-commit run --all-files --hook-stage pre-push
	@if [ -d node_modules/esbuild ]; then npm test; \
	else echo "yeah suite not run: run 'npm ci' once (CI runs it in the yeah job)"; exit 1; fi

## Enable the hooks in this clone (pre-commit, commit-msg and pre-push stages).
hooks:
	pre-commit install
