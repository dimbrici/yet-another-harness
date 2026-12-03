#!/usr/bin/env bash
# Acceptance checks A1-A7 of .planning/specs/p1-container-runner.md, Stage 1.
#
# Evidence lands under $P1_EVIDENCE. A4, A5 and A7 are proven against the
# checked-in fixtures under fixtures/, never against a real configuration or a
# real credential. The one credential value used here is a synthetic sentinel
# that cannot authenticate anywhere.
set -Eeuo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${P1_EVIDENCE:-/tmp/orch/orch-workflows/p1/p1a}"
# The credential lives in throwaway scratch outside the bundle, so the A6 scan of
# the bundle stays honest: anything found there is a copy the run made, not the
# input handed over. The scratch tree is removed when the script exits.
SECRET="$(mktemp -d "${TMPDIR:-/tmp}/p1a-credential.XXXXXX")"
cleanup() { rm -rf "$SECRET"; }
trap cleanup EXIT
MANIFEST="$OUT/images.json"
SCAN_LOG="$(mktemp)"
PY=python3

step() { printf '\n=== %s\n' "$*"; }
record() { printf '%s: %s\n' "$1" "$2"; }

mkdir -p "$OUT" "$SECRET"

step "A1 one Dockerfile, two targets, pinned base"
"$PY" "$HERE/p1_runner.py" build --manifest "$MANIFEST" 2>&1 | tee "$OUT/a1-build.txt"
dockerfile_count=$(find "$HERE" -maxdepth 1 -name 'Dockerfile*' | wc -l | tr -d ' ')
targets=$(grep -c '^FROM .* AS ' "$HERE/Dockerfile")
record A1 "dockerfiles=$dockerfile_count stages=$targets manifest=$MANIFEST"
test "$dockerfile_count" = 1
test "$targets" -ge 2
jq -e '.base.pinnedDigest | test("^sha256:[0-9a-f]{64}$")' "$MANIFEST" >/dev/null
record A1 "base_digest_pinned=true"

AGENT_TAG=$("$PY" -c "import json;print(json.load(open('$MANIFEST'))['images']['agent']['tag'])")
VERIFIER_TAG=$("$PY" -c "import json;print(json.load(open('$MANIFEST'))['images']['verifier']['tag'])")

step "A2 agent image: no test toolchain, no check bundle"
"$PY" "$HERE/p1_runner.py" probe --target agent --image "$AGENT_TAG" | tee "$OUT/a2-agent.txt"
grep -q '^probes=.* failures=0$' "$OUT/a2-agent.txt"
record A2 "failures=0 image=$AGENT_TAG"

step "A3 verifier image: test toolchain and check bundle present"
"$PY" "$HERE/p1_runner.py" probe --target verifier --image "$VERIFIER_TAG" | tee "$OUT/a3-verifier.txt"
grep -q '^probes=.* failures=0$' "$OUT/a3-verifier.txt"
record A3 "failures=0 image=$VERIFIER_TAG"

step "A5 record the fixture configuration into a trial"
rm -rf "$OUT/trial-env"
"$PY" "$HERE/p1_runner.py" prepare-trial \
  --config "$HERE/fixtures/config.env-credential.json" \
  --trial-dir "$OUT/trial-env" --images "$MANIFEST" | tee "$OUT/a5-prepare.txt"
grep -q '^cmp=identical$' "$OUT/a5-prepare.txt"
cmp "$HERE/fixtures/config.env-credential.json" "$OUT/trial-env/config.json"
sha_recorded=$(jq -r '.config.sha256' "$OUT/trial-env/trial.json")
sha_mounted=$(shasum -a 256 "$OUT/trial-env/config.json" | cut -d' ' -f1)
test "$sha_recorded" = "$sha_mounted"
record A5 "sha256=$sha_recorded byte_identical=true"

step "A4 and A7: recorded config mounts read-only, env credential forwarded by name only"
sentinel="p1-synthetic-sentinel-not-a-credential-0001"
rm -f "$SECRET/auth.json"
python3 - "$SECRET/auth.json" "$sentinel" <<'PY'
import json, sys
path, value = sys.argv[1], sys.argv[2]
# The harness credential store is keyed by provider id and holds typed entries.
with open(path, "w", encoding="utf-8") as handle:
    json.dump({"p1-fixture": {"type": "api_key", "key": value}}, handle)
PY
chmod 0400 "$SECRET/auth.json"

P1_FIXTURE_API_KEY="$sentinel" "$PY" "$HERE/p1_runner.py" run-agent \
  --trial-dir "$OUT/trial-env" --env-credential P1_FIXTURE_API_KEY --probe-credential \
  | tee "$OUT/a7-env-credential.txt"
grep -q '^credential_env_names=.*P1_FIXTURE_API_KEY' "$OUT/a7-env-credential.txt"
grep -q '^recorded_config_readonly=true' "$OUT/a7-env-credential.txt"
grep -q '^auth_check_status=ready' "$OUT/a7-env-credential.txt"
grep -q '^config_copy_in_bundle=false' "$OUT/a7-env-credential.txt"
grep -q '^models_file=written' "$OUT/a7-env-credential.txt"
record A7 "path=env-credential auth_status=ready copy_in_bundle=false"

step "A4 negative control: the same run without a credential"
# The probe exits non-zero when the credential is unavailable; that is the expected
# outcome here, so the assertions are made on the captured output instead.
if "$PY" "$HERE/p1_runner.py" run-agent \
  --trial-dir "$OUT/trial-env" --probe-credential >"$OUT/a4-negative-control.txt" 2>&1; then
  record A4 "negative_control=unexpected_success"
  exit 1
fi
grep -q '^credential_env_names=none$' "$OUT/a4-negative-control.txt"
grep -q '^auth_check_status=not_ready' "$OUT/a4-negative-control.txt"
record A4 "negative_control=credential_absent_detected"

step "A7 second path: credential file mounted read-only"
rm -rf "$OUT/trial-auth"
"$PY" "$HERE/p1_runner.py" prepare-trial \
  --config "$HERE/fixtures/config.auth-file.json" \
  --trial-dir "$OUT/trial-auth" --images "$MANIFEST" >"$OUT/a7-prepare-auth.txt"
"$PY" "$HERE/p1_runner.py" run-agent \
  --trial-dir "$OUT/trial-auth" --auth-file "$SECRET/auth.json" \
  --probe-credential | tee "$OUT/a7-auth-file.txt"
grep -q '^auth_file=present$' "$OUT/a7-auth-file.txt"
grep -q '^auth_file_readonly=true' "$OUT/a7-auth-file.txt"
grep -q '^auth_check_status=ready' "$OUT/a7-auth-file.txt"
grep -q '^credential_copy_in_bundle=false' "$OUT/a7-auth-file.txt"
record A7 "path=auth-file auth_status=ready readonly=true copy_in_bundle=false"

step "A6 scan positive control: the scan must catch a planted copy"
mkdir -p "$SECRET/canary"
cp "$SECRET/auth.json" "$SECRET/canary/auth-copy.json"
chmod 0600 "$SECRET/canary/auth-copy.json"
if "$PY" "$HERE/p1_runner.py" scan --bundle "$SECRET/canary" \
  --credential-file "$SECRET/auth.json" >"$OUT/a6-canary.txt" 2>&1; then
  record A6 "canary=undetected"
  exit 1
fi
grep -q 'credential-file=yes' "$OUT/a6-canary.txt"
record A6 "canary=detected"

step "A6 scan the saved bundle for credential material"
"$PY" "$HERE/p1_runner.py" scan --bundle "$OUT" \
  --credential-file "$SECRET/auth.json" > "$SCAN_LOG"
cp "$SCAN_LOG" "$OUT/a6-scan.txt"
cat "$OUT/a6-scan.txt"
grep -q "^scan_result=clean" "$OUT/a6-scan.txt"
record A6 "scan_result=clean files=$(grep -c 'credential-file=' "$OUT/a6-scan.txt")"

printf '\nacceptance: all checks A1-A7 passed\n'
