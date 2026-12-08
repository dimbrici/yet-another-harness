#!/bin/sh
# Start the Colima VM that runs trials, with only this folder mounted into it, plus the local
# image registry that pin-images.sh pushes to. Rerunning it converges to the same state.
#
# usage: ./colima.sh        (profile: $COLIMA_PROFILE, default trial-runner)
# Why Colima: Harbor's allowlist and no-network modes need nftables `fib` for the inet family
# (CONFIG_NFT_FIB_INET), which Docker Desktop's kernel lacks and Colima's Ubuntu kernel has.
set -e
cd "$(dirname "$0")"
profile="${COLIMA_PROFILE:-trial-runner}"
previous=$(docker context show 2>/dev/null || true)
# A mount change only applies on a fresh start.
if colima status --profile "$profile" >/dev/null 2>&1; then colima stop --profile "$profile"; fi
colima start --profile "$profile" --vm-type vz --cpu 4 --memory 6 --disk 30 --mount "$PWD:w"
# colima start makes its context the global default; give the previous one back.
if [ -n "$previous" ]; then docker context use "$previous" >/dev/null; fi
export DOCKER_CONTEXT="colima-$profile"
docker ps --format '{{.Names}}' | grep -qx trial-registry ||
  docker run -d --name trial-registry --restart unless-stopped -p 127.0.0.1:5001:5000 \
    registry:2@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373 >/dev/null
echo "ready: DOCKER_CONTEXT=$DOCKER_CONTEXT, registry at 127.0.0.1:5001 inside the VM"
