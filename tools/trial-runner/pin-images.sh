#!/bin/sh
# Build a task's two images once, push them to the VM's registry, and pin both by digest in
# task.toml. Every trial of the task then starts from those exact images; nothing is rebuilt.
# Rerun after changing the task's environment/ or tests/.
#
# usage: ./pin-images.sh <task-name>
set -e
cd "$(dirname "$0")"
task="tasks/$1"
[ -f "$task/task.toml" ] || { echo "no such task: $task" >&2; exit 64; }
export DOCKER_CONTEXT="colima-${COLIMA_PROFILE:-trial-runner}"
pin() {  # <build dir> <image name>: prints the pushed image's registry digest
  # No provenance/SBOM attestations: they carry build metadata, so identical builds would get new digests.
  docker build -q --provenance=false --sbom=false -t "localhost:5001/$2:latest" "$1" >/dev/null
  docker push -q "localhost:5001/$2:latest" >/dev/null
  docker inspect --format '{{index .RepoDigests 0}}' "localhost:5001/$2:latest"
}
agent=$(pin "$task/environment" "trial-$1-agent")
verifier=$(pin "$task/tests" "trial-$1-verifier")
python3 -I - "$task/task.toml" "$agent" "$verifier" <<'PY'
import re, sys
path, agent, verifier = sys.argv[1:]
text = open(path).read()
for section, image in (("environment", agent), ("verifier.environment", verifier)):
    header = re.search(rf"^\[{re.escape(section)}\]\n", text, re.M)
    if not header:
        sys.exit(f"{path} has no [{section}] section")
    end = text.find("\n[", header.end())
    end = len(text) if end < 0 else end + 1
    body = re.sub(r"^docker_image = .*\n", "", text[header.end():end], flags=re.M)
    text = text[:header.end()] + f'docker_image = "{image}"\n' + body + text[end:]
open(path, "w").write(text)
PY
echo "pinned $task: $agent, $verifier"
