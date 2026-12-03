#!/usr/bin/env python3
"""P1 container runner: images, per-trial configuration and credential substrate.

Stage 1 of the P1 container runner of `.planning/specs/p1-container-runner.md`. This
module builds the two images from the single Dockerfile in this directory, prepares a
per-trial record from a configuration file, runs the agent container with that
configuration mounted read-only, proves the image toolchain contents, and scans a trial
bundle or an image for credential material.

Run control, stop, arm switching, workspace deltas, verdicts and grading belong to later
stages and are deliberately absent here.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DOCKERFILE = HERE / "Dockerfile"
PLATFORM = "linux/arm64"
TARGETS = ("agent", "verifier")
RECORD_SCHEMA = 1

CONFIG_MOUNT = "/trial/config.json"
AGENT_DIR = "/p1/agent"
CREDENTIAL_MOUNT = f"{AGENT_DIR}/auth.json"
WORKSPACE_MOUNT = "/workspace"
PROBE_FLAG = "--probe-credential"

# The deliverable never names a vendor, a model, or a credential value, so this file
# cannot carry the audit vocabulary either. `names` reads it from a file handed in at
# run time; see `--names-file`.

# A per-trial configuration file never carries a credential value. A value may only be
# referred to by environment variable name (`"$NAME"`), which the harness resolves at
# run time from the container environment.
ENV_REFERENCE = re.compile(r"^\$[A-Z_][A-Z0-9_]*$")
SECRET_KEYS = frozenset(
    {
        "apikey",
        "secret",
        "clientsecret",
        "token",
        "accesstoken",
        "password",
        "passwd",
        "credential",
        "credentials",
        "accesskey",
        "privatekey",
    }
)

# Common credential shapes. Applied to saved artifacts and to image filesystems; the
# patterns deliberately match the shape only, never a particular provider.
SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("api-key-prefix", re.compile(r"sk-[A-Za-z0-9_-]{20,}")),
    ("private-key-block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("bearer-token", re.compile(r"bearer [A-Za-z0-9._-]{24,}", re.IGNORECASE)),
    ("aws-access-key", re.compile(r"AKIA[0-9A-Z]{16}")),
)

# Shortest string that counts as a candidate credential value in a saved artifact.
MIN_SECRET_LENGTH = 12

# Bytes of one file that the shape scan reads; hashing always covers the whole file.
SCAN_LIMIT = 8 << 20

# Acceptance probes (spec rows A2 and A3). Each probe is one command run inside the
# image; `expect_present` says whether exit status 0 means the probe passed.
PROBES: dict[str, tuple[dict[str, Any], ...]] = {
    "agent": (
        {
            "label": "no python interpreter (grading runtime absent)",
            "command": "command -v python3",
            "expect_present": False,
        },
        {
            "label": "no pytest (grading runner absent)",
            "command": "python3 -m pytest --version",
            "expect_present": False,
        },
        {
            "label": "no jest test runner",
            "command": "command -v jest",
            "expect_present": False,
        },
        {
            "label": "no vitest test runner",
            "command": "command -v vitest",
            "expect_present": False,
        },
        {
            "label": "no go toolchain",
            "command": "command -v go",
            "expect_present": False,
        },
        {
            "label": "no cargo toolchain",
            "command": "command -v cargo",
            "expect_present": False,
        },
        {
            "label": "no check tree under /opt/p1-checks",
            "command": "test -e /opt/p1-checks",
            "expect_present": False,
        },
        {
            "label": "harness binary and one runtime are present",
            "command": "pi --version",
            "expect_present": True,
        },
    ),
    "verifier": (
        {
            "label": "python interpreter present",
            "command": "python3 --version",
            "expect_present": True,
        },
        {
            "label": "pytest present",
            "command": "python3 -m pytest --version",
            "expect_present": True,
        },
        {
            "label": "check tree present",
            "command": "test -d /opt/p1-checks/tests",
            "expect_present": True,
        },
        {
            "label": "check tree lists its tests",
            "command": "find /opt/p1-checks -name 'test_*.py'",
            "expect_present": True,
        },
        {
            "label": "check suite runs",
            "command": "cd /tmp && python3 -m pytest /opt/p1-checks/tests -q",
            "expect_present": True,
        },
    ),
}


# --------------------------------------------------------------------------- helpers


def die(message: str, code: int = 2) -> None:
    """Report a runner error on stderr and exit with `code`."""
    print(f"p1-runner: {message}", file=sys.stderr)
    raise SystemExit(code)


def iso_now() -> str:
    """Return the current UTC time in ISO 8601 form, without microseconds."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sha256_file(path: Path) -> str:
    """Return the hex SHA-256 of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def docker_out(argv: Sequence[str]) -> str:
    """Run a docker command and return its stdout, dying with its stderr on failure."""
    proc = subprocess.run(
        ["docker", *argv], check=False, text=True, capture_output=True
    )
    if proc.returncode != 0:
        die(f"docker {argv[0]} failed ({proc.returncode}): {proc.stderr.strip()}")
    return proc.stdout


def docker_stream(argv: Sequence[str]) -> int:
    """Run a docker command with inherited stdio (for long builds) and return its code."""
    return subprocess.run(["docker", *argv], check=False).returncode


def image_inspect(tag: str) -> dict[str, Any]:
    """Return `docker image inspect` data for one image."""
    return json.loads(docker_out(["image", "inspect", tag]))[0]


def git_revision() -> str | None:
    """Return the current commit of the working tree, if it is a git checkout."""
    try:
        rev = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(HERE),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    except OSError:
        return None
    if rev.returncode != 0:
        return None
    revision = rev.stdout.strip()
    return revision or None


def read_base_image() -> str:
    """Return the digest-pinned base image reference pinned by the Dockerfile."""
    pattern = re.compile(r"^ARG\s+BASE_IMAGE=(\S+)$", re.MULTILINE)
    match = pattern.search(DOCKERFILE.read_text(encoding="utf-8"))
    if not match:
        die(f"no ARG BASE_IMAGE pin found in {DOCKERFILE}")
    reference = match.group(1)
    if "@sha256:" not in reference:
        die(f"base image {reference} is not digest-pinned")
    return reference


def write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write a JSON artifact with a stable key order and a trailing newline."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def load_json(path: Path, label: str) -> dict[str, Any]:
    """Read a JSON object, dying on a missing file or a non-object payload."""
    if not path.is_file():
        die(f"{label} not found: {path}", 1)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        die(f"{label} is not valid JSON ({error.msg} at offset {error.pos})", 1)
    if not isinstance(data, dict):
        die(f"{label} must be a JSON object", 1)
    return data


# ------------------------------------------------------------------ configuration guard


def normalized_key(name: str) -> str:
    """Return a key name reduced to lowercase letters for secret-key comparison."""
    return re.sub(r"[^a-z]", "", name.lower())


def assert_no_credential_value(node: object, where: str) -> None:
    """Refuse a configuration object that carries a credential value.

    Walks the whole structure and dies if a secret-looking key holds a literal string.
    Environment references (`"$NAME"`) are allowed: the value stays outside the file.
    """
    if isinstance(node, dict):
        for key, value in node.items():
            trail = f"{where}.{key}"
            if (
                isinstance(value, str)
                and value
                and normalized_key(key) in SECRET_KEYS
                and not ENV_REFERENCE.match(value)
            ):
                die(
                    f"configuration key {trail} carries a literal value; refer to an "
                    'environment variable name instead (for example "$PROVIDER_API_KEY")',
                    1,
                )
            assert_no_credential_value(value, trail)
    elif isinstance(node, list):
        for index, value in enumerate(node):
            assert_no_credential_value(value, f"{where}[{index}]")
    # Scalars, booleans and nulls carry no credential value of their own.


def load_config(path: Path) -> dict[str, Any]:
    """Read and validate a per-trial configuration file."""
    config = load_json(path, "configuration file")
    if not config:
        die("configuration file is empty", 1)
    assert_no_credential_value(config, "config")
    return config


# ------------------------------------------------------------------------------ build


def image_record(tag: str, target: str) -> dict[str, Any]:
    """Describe one built image: its identity and the toolchain versions it reports."""
    inspect = image_inspect(tag)
    return {
        "target": target,
        "tag": tag,
        "id": inspect.get("Id"),
        "repoDigests": inspect.get("RepoDigests") or [],
        "sizeBytes": inspect.get("Size"),
        "os": inspect.get("Os"),
        "architecture": inspect.get("Architecture"),
        "builtAt": inspect.get("Created"),
        "reportedVersions": tool_version_lines(tag, target),
    }


def tool_version_lines(tag: str, target: str) -> list[str]:
    """Return the toolchain versions reported from inside a built image."""
    commands = {
        "agent": "pi --version; herdr --version; node --version",
        "verifier": "python3 --version; python3 -m pytest --version | head -n 1",
    }
    proc = subprocess.run(
        ["docker", "run", "--rm", "--platform", PLATFORM, "--entrypoint", "sh", tag]
        + ["-c", commands[target]],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if proc.returncode != 0:
        die(f"toolchain probe failed inside {tag}:\n{proc.stdout.strip()}")
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def cmd_build(args: argparse.Namespace) -> int:
    """Build both targets from the single Dockerfile and record the images manifest."""
    base_reference = args.base or read_base_image()
    if "@sha256:" not in base_reference:
        die(f"base image {base_reference} is not digest-pinned")
    manifest_path = Path(args.manifest)
    revision = git_revision()
    print(f"base_image={base_reference}")
    print(f"dockerfile={DOCKERFILE}")
    print(f"platform={PLATFORM}")
    if revision:
        print(f"commit={revision}")

    manifest: dict[str, Any] = {
        "schema": RECORD_SCHEMA,
        "builtAt": iso_now(),
        "platform": PLATFORM,
        "commit": revision,
        "dockerfile": str(DOCKERFILE.relative_to(HERE)),
        "base": {
            "ref": base_reference,
            "pinnedDigest": base_reference.split("@", 1)[1],
        },
        "images": {},
    }
    for target in TARGETS:
        tag = f"{args.tag_prefix}-{target}:{args.tag_suffix}"
        print(f"\n=== docker build --target {target} -t {tag}")
        code = docker_stream(
            [
                "build",
                "--platform",
                PLATFORM,
                "--target",
                target,
                "--build-arg",
                f"BASE_IMAGE={base_reference}",
                "-t",
                tag,
                "-f",
                str(DOCKERFILE),
                str(HERE),
            ]
        )
        if code != 0:
            die(f"build of target {target} failed with exit code {code}", 1)
        manifest["images"][target] = image_record(tag, target)

    write_json(manifest_path, manifest)
    for target, record in manifest["images"].items():
        print(f"{target}: {record['id']} {record['os']}/{record['architecture']}")
    print(f"manifest={manifest_path}")
    return 0


# --------------------------------------------------------------------- prepare a trial


def cmd_prepare_trial(args: argparse.Namespace) -> int:
    """Record a configuration file into a trial directory and hash the recorded copy."""
    source = Path(args.config).resolve()
    trial_dir = Path(args.trial_dir).resolve()
    record_path = trial_dir / "config.json"
    if record_path.exists() and not args.force:
        die(f"trial already holds a recorded configuration: {record_path}", 1)

    load_config(source)  # validates shape and refuses a credential value
    trial_dir.mkdir(parents=True, exist_ok=True)
    record_path.write_bytes(source.read_bytes())
    record_path.chmod(0o444)

    source_hash = sha256_file(source)
    recorded_hash = sha256_file(record_path)
    if source_hash != recorded_hash:
        die("recorded copy differs from the source configuration", 1)

    images = None
    if args.images:
        images = load_json(Path(args.images), "images manifest").get("images")

    record = {
        "schema": RECORD_SCHEMA,
        "createdAt": iso_now(),
        "commit": git_revision(),
        "config": {
            "recordedCopy": "config.json",
            "source": str(source),
            "sha256": recorded_hash,
            "bytes": record_path.stat().st_size,
            "mode": "0444",
        },
        "mounts": [
            {"source": str(record_path), "target": CONFIG_MOUNT, "mode": "ro"},
        ],
        "images": images,
    }
    write_json(trial_dir / "trial.json", record)
    print(f"source={source}")
    print(f"recorded={record_path}")
    print(f"sha256={recorded_hash}")
    print("cmp=identical")
    print(f"record={trial_dir / 'trial.json'}")
    return 0


# ----------------------------------------------------------------------- run the agent


def recorded_config_hash(record: dict[str, Any], trial_dir: Path) -> str:
    """Verify the recorded copy still matches the trial record and return its hash."""
    config_path = trial_dir / str(record["config"]["recordedCopy"])
    if not config_path.is_file():
        die(f"recorded configuration missing from the trial: {config_path}", 1)
    return sha256_file(config_path)


def trial_dir_copies(trial_dir: Path, args: argparse.Namespace) -> list[str]:
    """Return trial-directory files that reproduce the handed-over credential.

    Two independent checks: a file whose bytes equal the credential file, and a file
    whose text contains a value taken from it.
    """
    needles: list[bytes] = []
    credential_hash: str | None = None
    if args.auth_file:
        credential = Path(args.auth_file).resolve()
        needles = [credential.read_bytes()]
        credential_hash = sha256_file(credential)
    elif args.env_credential:
        value = os.environ.get(args.env_credential, "")
        if len(value) >= MIN_SECRET_LENGTH:
            needles = [value.encode()]
    if not needles and credential_hash is None:
        return []

    copies: list[str] = []
    for path in sorted(trial_dir.rglob("*")):
        if not path.is_file():
            continue
        relative = str(path.relative_to(trial_dir))
        if credential_hash is not None and sha256_file(path) == credential_hash:
            copies.append(relative)
            continue
        blob = path.read_bytes()
        if any(needle in blob for needle in needles):
            copies.append(relative)
    return copies


def cmd_run_agent(args: argparse.Namespace) -> int:
    """Run the agent container with the recorded configuration mounted read-only."""
    trial_dir = Path(args.trial_dir).resolve()
    record = load_json(trial_dir / "trial.json", "trial record")
    expected = str(record["config"]["sha256"])
    actual = recorded_config_hash(record, trial_dir)
    if actual != expected:
        die(f"recorded configuration changed on disk ({actual} != {expected})", 1)

    if args.auth_file and args.env_credential:
        die("pass one credential path, not both (--auth-file or --env-credential)", 1)

    image = args.image or (record.get("images") or {}).get("agent", {}).get("tag")
    if not image:
        die("no agent image: pass --image or prepare the trial with --images", 1)

    argv: list[str] = [
        "run",
        "--rm",
        "--platform",
        PLATFORM,
        "--workdir",
        WORKSPACE_MOUNT,
    ]
    argv += [
        "-v",
        f"{trial_dir / str(record['config']['recordedCopy'])}:{CONFIG_MOUNT}:ro",
    ]
    if args.workspace:
        workspace = Path(args.workspace).resolve()
        if not workspace.is_dir():
            die(f"workspace is not a directory: {workspace}", 1)
        argv += ["-v", f"{workspace}:{WORKSPACE_MOUNT}:rw"]
    if args.auth_file:
        credential = Path(args.auth_file).resolve()
        if not credential.is_file():
            die(f"credential file not found: {credential}", 1)
        argv += ["-v", f"{credential}:{CREDENTIAL_MOUNT}:ro"]
    if args.env_credential:
        name = args.env_credential
        if not re.match(r"^[A-Z][A-Z0-9_]*$", name):
            die(
                f"--env-credential expects an upper-case variable name, got {name!r}", 1
            )
        if name not in os.environ:
            die(f"host environment does not define {name}; nothing to forward", 1)
        argv += ["-e", name]

    argv.append(image)
    if args.probe_credential:
        argv.append(PROBE_FLAG)
    argv.extend(args.container_args or [])

    # The invocation is printed with the credential reduced to its mount point or its
    # variable name. No value is read, formatted or written by this runner.
    print(" ".join(["docker", *argv]))
    if args.dry_run:
        return 0

    if not args.probe_credential:
        return subprocess.run(["docker", *argv], check=False).returncode

    proc = subprocess.run(
        ["docker", *argv],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    sys.stdout.write(proc.stdout)
    # Independently of what the container reports, prove by scanning the host trial
    # directory that no credential material was copied into it.
    copied = trial_dir_copies(trial_dir, args)
    print(f"credential_copy_in_trial={'true' if copied else 'false'}")
    if copied:
        die(f"credential material leaked into the trial directory: {copied}", 1)
    return proc.returncode


# ----------------------------------------------------------------------------- probes


def run_in_image(image: str, command: str) -> tuple[int, str]:
    """Run one shell probe inside an image and return its exit code and output."""
    proc = subprocess.run(
        ["docker", "run", "--rm", "--platform", PLATFORM, "--entrypoint", "sh", image]
        + ["-c", command],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    return proc.returncode, proc.stdout.strip()


def cmd_probe(args: argparse.Namespace) -> int:
    """Run the probe list for a target and report each probe's raw result."""
    failures = 0
    for probe in PROBES[args.target]:
        code, output = run_in_image(args.image, probe["command"])
        verdict = "ok" if (code == 0) == probe["expect_present"] else "FAIL"
        if verdict == "FAIL":
            failures += 1
        shown = output if output else "(no output)"
        print(f"[{verdict}] {probe['label']}")
        print(f"  $ {probe['command']}")
        print(
            f"  exit={code} expected={'present' if probe['expect_present'] else 'absent'}"
        )
        print(f"  {shown.replace(chr(10), chr(10) + '  ')}")
    print(f"probes={len(PROBES[args.target])} failures={failures}")
    return 1 if failures else 0


# ------------------------------------------------------------------------------ scan


def secret_findings(path: Path) -> list[str]:
    """Return the names of the secret shapes found in one file."""
    try:
        data = path.read_bytes()
    except OSError as error:
        return [f"unreadable: {error.strerror}"]
    if b"\x00" in data[:4096]:
        return []  # binary payload: matched by hash comparison only
    text = data[:SCAN_LIMIT].decode("utf-8", errors="replace")
    return [name for name, pattern in SECRET_PATTERNS if pattern.search(text)]


def _collect_strings(node: object, minimum: int) -> set[bytes]:
    """Collect every string leaf of a decoded JSON document at or above `minimum` characters."""
    if isinstance(node, str):
        return {node.encode()} if len(node) >= minimum else set()
    if isinstance(node, dict):
        children = list(node.keys()) + list(node.values())
    elif isinstance(node, list):
        children = list(node)
    else:
        return set()
    found: set[bytes] = set()
    for child in children:
        found |= _collect_strings(child, minimum)
    return found


def _credential_candidates(credential_file: Path) -> set[bytes]:
    """Value-level fingerprints of the credential file: never returns, only compares."""
    raw = credential_file.read_bytes()
    candidates = {raw}
    try:
        document = json.loads(raw)
    except json.JSONDecodeError:
        return candidates
    candidates |= _collect_strings(document, MIN_SECRET_LENGTH)
    return candidates


def _contains_candidate(blob: bytes, values: set[bytes]) -> bool:
    """True when `blob` carries any candidate value as a substring."""
    return any(value in blob for value in values)


def scan_bundle(bundle: Path, credential_file: Path | None) -> list[str]:
    """Hash-compare a saved bundle against the credential file; report any copy."""
    files = sorted(path for path in bundle.rglob("*") if path.is_file())
    credential_hashes: set[str] = set()
    candidates: set[bytes] = set()
    if credential_file is not None:
        credential_hashes.add(sha256_file(credential_file))
        candidates = _credential_candidates(credential_file)
    failures: list[str] = []
    for path in files:
        relative = path.relative_to(bundle).as_posix()
        raw = path.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        match = "yes" if digest in credential_hashes else "no"
        shapes = secret_findings(path)
        print(
            f"{digest}  {relative}  credential-file={match}  shapes={','.join(shapes) or 'none'}"
        )
        if match == "yes":
            failures.append(f"{relative} is byte-identical to the credential file")
        if shapes:
            failures.append(
                f"{relative} carries secret-shaped text: {','.join(shapes)}"
            )
        if candidates and _contains_candidate(raw, candidates):
            failures.append(f"{relative} carries a value from the credential file")
    return failures


# GNU grep exits 2 on every path it cannot read, and /proc, /sys and /dev are full
# of them. Those pseudo-filesystems hold no image content, so the walk skips them
# instead of reporting their errors as a failed scan.
PSEUDO_FS_EXCLUDES = ("--exclude-dir=proc", "--exclude-dir=sys", "--exclude-dir=dev")


def scan_image(image: str) -> tuple[list[str], list[str]]:
    """Search an image filesystem for secret shapes.

    Return ``(findings, scan_errors)``. A finding is a grep match. A scan error is
    a grep run that failed or produced output that does not match its exit code.
    Both are failures for the caller: an unreadable scan never means a clean image.
    """
    findings: list[str] = []
    scan_errors: list[str] = []
    base = ["run", "--rm", "--platform", PLATFORM, "--entrypoint", "/bin/grep", image]
    for name, pattern in SECRET_PATTERNS:
        argv = base + ["-rIlE", "-i", *PSEUDO_FS_EXCLUDES, "-e", pattern.pattern, "/"]
        proc = subprocess.run(
            ["docker", *argv], check=False, text=True, capture_output=True
        )
        hits = [line for line in proc.stdout.splitlines() if line.strip()]
        if proc.returncode == 0 and hits:
            print(f"{name}: {len(hits)} hit(s)")
            for line in hits:
                print(f"  {line}")
            findings.append(f"{image}: {name}: {len(hits)} hit(s)")
        elif proc.returncode == 1 and not hits:
            print(f"{name}: no hits")
        else:
            # Exit 2 is a grep error; exit 0 without output, or exit 1 with output,
            # cannot be classified. None of them proves absence, so fail closed.
            message = (
                f"{image}: {name}: scan error (exit {proc.returncode}, "
                f"{len(hits)} unclassified line(s))"
            )
            detail = proc.stderr.strip().splitlines()
            if detail:
                message = f"{message}: {detail[0]}"
            print(message)
            scan_errors.append(message)
    return findings, scan_errors


def cmd_scan(args: argparse.Namespace) -> int:
    """Scan a saved bundle and/or a built image for credential material.

    Exit 0 means clean, 1 means findings, 2 means the scan itself failed. A scan
    error is never folded into a clean result.
    """
    findings: list[str] = []
    scan_errors: list[str] = []
    if args.credential_file:
        credential_file = Path(args.credential_file)
        if not credential_file.is_file():
            die(f"credential file not found: {credential_file}", 1)
        print(f"credential_file_sha256={sha256_file(credential_file)}")
    else:
        credential_file = None
    if args.bundle:
        print(f"=== bundle {Path(args.bundle).resolve()}")
        findings += scan_bundle(Path(args.bundle).resolve(), credential_file)
    for image in args.image or []:
        print(f"=== image {image}")
        image_findings, image_errors = scan_image(image)
        findings += image_findings
        scan_errors += image_errors
    if not args.bundle and not args.image:
        die("scan needs --bundle and/or --image", 2)
    scanned = len(list(Path(args.bundle).rglob("*"))) if args.bundle else 0
    scanned += len(args.image or [])
    if scan_errors:
        print(
            f"scan_result=scan_error errors={len(scan_errors)} findings={len(findings)}"
        )
        for scan_error in scan_errors:
            print(f"  - scan error: {scan_error}")
        for finding in findings:
            print(f"  - {finding}")
        return 2
    if findings:
        print(f"scan_result=dirty findings={len(findings)}")
        for finding in findings:
            print(f"  - {finding}")
        return 1
    print(f"scan_result=clean entries={scanned}")
    return 0


def cmd_names(args: argparse.Namespace) -> int:
    """Report reserved vendor and model names found under the given paths.

    The vocabulary comes from ``--names-file``, one name per line. It is not built
    into this file: the deliverable must not spell those words anywhere.
    """
    names_file = Path(args.names_file)
    if not names_file.is_file():
        die(f"names file not found: {names_file}", 2)
    names = [
        line.strip().lower()
        for line in names_file.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]
    if not names:
        die(f"names file lists no names: {names_file}", 2)
    hits: list[str] = []
    for raw in args.paths:
        root = Path(raw)
        files = [root] if root.is_file() else sorted(root.rglob("*"))
        for path in files:
            if not path.is_file():
                continue
            try:
                raw = path.read_bytes()[:SCAN_LIMIT]
            except OSError:
                continue
            text = raw.decode("utf-8", errors="replace").lower()
            found = [name for name in names if name in text]
            if found:
                hits.append(f"{path}: {','.join(found)}")
    for hit in hits:
        print(hit)
    if hits:
        print(f"names_result=dirty hits={len(hits)}")
        return 1
    print("names_result=clean")
    return 0


# ------------------------------------------------------------------------------- cli


def build_parser() -> argparse.ArgumentParser:
    """Build the command line interface of the stage-1 runner."""
    parser = argparse.ArgumentParser(
        prog="p1_runner.py",
        description=(
            "Stage-1 P1 container substrate: build the agent and verifier images, record "
            "a per-trial configuration, run the agent container, probe the images, scan "
            "for credential material."
        ),
    )
    commands = parser.add_subparsers(dest="command", required=True)

    build = commands.add_parser(
        "build", help="build both targets and write the images manifest"
    )
    build.add_argument("--manifest", default="images.json", help="images manifest path")
    build.add_argument(
        "--tag-prefix", default="p1", help="image tag prefix (default: p1)"
    )
    build.add_argument(
        "--tag-suffix", default="local", help="image tag suffix (default: local)"
    )
    build.add_argument("--base", help="override the digest-pinned base image reference")
    build.set_defaults(handler=cmd_build)

    prepare = commands.add_parser(
        "prepare-trial", help="record a configuration file into a trial directory"
    )
    prepare.add_argument("--config", required=True, help="configuration file to record")
    prepare.add_argument("--trial-dir", required=True, help="trial directory to create")
    prepare.add_argument(
        "--images", help="images manifest to copy into the trial record"
    )
    prepare.add_argument(
        "--force", action="store_true", help="replace an existing recording"
    )
    prepare.set_defaults(handler=cmd_prepare_trial)

    run_agent = commands.add_parser(
        "run-agent",
        help="run the agent container with the configuration mounted read-only",
    )
    run_agent.add_argument(
        "--trial-dir", required=True, help="prepared trial directory"
    )
    run_agent.add_argument(
        "--image", help="agent image (default: from the trial record)"
    )
    run_agent.add_argument(
        "--auth-file", help="credential file mounted read-only (Rule 1.4)"
    )
    run_agent.add_argument(
        "--env-credential", help="environment variable forwarded by name"
    )
    run_agent.add_argument("--workspace", help="workspace directory mounted writable")
    run_agent.add_argument(
        "--probe-credential",
        action="store_true",
        help="print the credential availability probe",
    )
    run_agent.add_argument(
        "--dry-run", action="store_true", help="print the invocation only"
    )
    run_agent.add_argument(
        "container_args",
        nargs="*",
        help="arguments forwarded to the container entrypoint",
    )
    run_agent.set_defaults(handler=cmd_run_agent)

    probe = commands.add_parser(
        "probe", help="run the probe list of one target inside its image"
    )
    probe.add_argument("--target", required=True, choices=TARGETS)
    probe.add_argument("--image", required=True, help="image tag to probe")
    probe.set_defaults(handler=cmd_probe)

    scan = commands.add_parser(
        "scan", help="scan a bundle or an image for credential material"
    )
    scan.add_argument("--bundle", help="saved trial bundle to hash and scan")
    scan.add_argument("--credential-file", help="credential file to compare by hash")
    scan.add_argument("--image", action="append", help="image to search (repeatable)")
    scan.set_defaults(handler=cmd_scan)

    names = commands.add_parser(
        "names", help="report reserved vendor or model names under a path"
    )
    names.add_argument("--names-file", required=True, help="one reserved name per line")
    names.add_argument("paths", nargs="+", help="files or directories to read")
    names.set_defaults(handler=cmd_names)

    return parser


def main(argv: list[str] | None = None) -> int:
    """Parse arguments and dispatch to the selected command."""
    args = build_parser().parse_args(argv)
    if (
        args.command == "run-agent"
        and args.container_args
        and args.container_args[0] == "--"
    ):
        args.container_args = args.container_args[1:]
    return int(args.handler(args))


if __name__ == "__main__":
    raise SystemExit(main())
