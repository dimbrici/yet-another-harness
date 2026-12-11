#!/bin/sh
# Run one Harbor job of pi trials in the Colima VM (start it once with ./colima.sh).
# Network: the measured container may reach only llmproxy; the verifier has no network.
# The real API key exists only inside the proxy container.
#
# usage: [TASK=<task>] [MODEL=<provider model>] ./run.sh <job-name> [extra harbor args...]
#   MODEL unset: scripted mock model and a fake canary key, no cost.
#   MODEL set:   Command Code through the credential proxy, e.g. MODEL=deepseek/deepseek-v4.1-flash
# Ends with a leak scan (fails if the key appears in saved output) and the trial verdicts.
set -e
cd "$(dirname "$0")"
name="$1"; shift
mkdir -p "logs/$name"
if [ -n "$MODEL" ]; then
  keyfile=key-cc.txt; compose=sidecars/compose-real.yaml; model="openai/$MODEL"
  trap 'rm -f key-cc.txt' EXIT INT TERM
  (umask 077; jq -r '.commandcode.access' "$HOME/.pi/agent/auth.json" > key-cc.txt)
else
  keyfile=key.txt; compose=sidecars/compose-mock.yaml; model=openai/mock-model
  [ -f key.txt ] || (umask 077; printf 'sk-canary-%s' "$(openssl rand -hex 16)" > key.txt)
fi
# env -i: Harbor would otherwise pick up any provider key exported in this shell.
env -i HOME="$HOME" PATH="$PATH" DOCKER_CONTEXT="colima-${COLIMA_PROFILE:-trial-runner}" \
  RUNNER_DIR="$PWD" RUN_NAME="$name" DUMMY_API_KEY=dummy-not-a-real-key \
  ./h run -p "tasks/${TASK:-hello}" -a pi -m "$model" \
  --base-url http://llmproxy:8080/v1 --api-format openai_chat_completions --api-key-name DUMMY_API_KEY \
  --ak version=1.8.0 --ak skip_install=true -e docker --extra-docker-compose "$compose" \
  -o jobs --job-name "$name" -y "$@"
hits=$(grep -rlF -f "$keyfile" jobs logs 2>/dev/null | wc -l | tr -d ' ')
echo "key hits in saved output: $hits"
[ "$hits" = 0 ]
node verdict/cli.ts "jobs/$name"
