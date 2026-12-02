# p1-runner

Container substrate for P1 trials. Two images from one Dockerfile, plus the
per-trial configuration and credential handling those images need.

Contract: `.planning/specs/p1-container-runner.md` (Rule 1, Rule 2, rows A1–A7).
This directory implements Stage 1 of four; it does not run an authenticated
agent turn.

## Images

One `Dockerfile`, two targets, one pinned base (`node:24-bookworm-slim` by
digest).

| Target     | Holds                                                        |
| ---------- | ------------------------------------------------------------ |
| `agent`    | harness CLI, workspace tooling, entrypoint. No test toolchain. |
| `verifier` | workspace tooling, `python3` + `pytest`, graded test tree.     |

Mounts, not bakes. A trial supplies the recorded configuration and the
credential at run time; neither is an image layer. The `agent` image installs
the harness CLI, Herdr (pinned release asset, checksum verified at build time),
and nothing else from the network.

## Runner

`p1_runner.py` is the only entry point, and it needs nothing but `python3` on
the host.

```text
p1_runner.py build         --manifest IMAGES.json
p1_runner.py prepare-trial --config CONFIG.json --trial-dir DIR --images IMAGES.json
p1_runner.py run-agent     --trial-dir DIR [--auth-file AUTH] [--probe-credential] [--dry-run]
p1_runner.py probe         --target {agent,verifier} --image TAG
p1_runner.py scan          --bundle DIR --credential-file AUTH
```

`build` records the resolved image digests in the manifest. `prepare-trial`
copies the recorded configuration into the trial directory read-only, records
its SHA-256 and the image digests, and refuses to overwrite an existing trial.
`run-agent` mounts the configuration at `/trial/config.json` with `:ro`, keeps
the harness state directory inside the container, and forwards a credential by
name only (`-e NAME`, never `-e NAME=VALUE`). `probe` fails the build if an
image is missing, has the wrong target, or fails its toolchain self-check.
`scan` reports credential material found in a saved artifact tree.

## Credential handling

The runner holds credential names and forms; the spec owns which names exist
(Rule 1.4). Two forms are supported, and the runner never prints a value:

- **environment** — the variable is exported in the caller's environment and
  passed with `-e NAME`, so the value travels as process environment and never
  as a command-line argument or a file the runner writes.
- **file** — a credential file is bind-mounted read-only into the harness state
  directory, which stays inside the container.

`run-agent --dry-run` prints the `docker run` invocation with every credential
value redacted, so a reviewer can see the shape of the command without seeing
the secret.

## Fixtures

`fixtures/` holds two synthetic recorded configurations, one per credential
form. They carry placeholder provider and model identifiers, no real settings,
and no credential. They exist so the mount, the forwarding, and the no-copy
proof can be exercised without touching a real configuration.

## Acceptance

`accept.sh` runs rows A1–A7 and writes evidence to `$P1_EVIDENCE`
(default `/tmp/orch/orch-workflows/p1/p1a`). It needs Docker and `python3`.

```text
tools/p1-runner/accept.sh
```

Every credential value the script uses is a synthetic sentinel that cannot
authenticate anywhere, created in throwaway scratch outside the evidence tree
and removed on exit. A7 is proven at the availability-probe ceiling: the
sentinel reaches the harness and the probe reports readiness, but no
authenticated agent turn runs, because provider reachability is not part of
this stage's authorization.
