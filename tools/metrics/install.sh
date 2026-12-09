#!/bin/sh
# Install crapper, dryer and mutator at the versions pinned in requirements.txt, into a
# virtual environment outside the repository (the tools would otherwise measure it).
#
#   tools/metrics/install.sh [VENV]
#
# VENV defaults to $METRICS_VENV, then ~/.cache/yet-another-harness/metrics-venv, the
# place measure.sh looks first. Needs Python 3.11 or later.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
venv=${1:-${METRICS_VENV:-${XDG_CACHE_HOME:-$HOME/.cache}/yet-another-harness/metrics-venv}}
python=${PYTHON:-python3}

"$python" -m venv "$venv"
"$venv/bin/python" -m pip install --quiet --disable-pip-version-check -r "$here/requirements.txt"
echo "installed crapper, dryer and mutator in $venv"
