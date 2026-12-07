#!/usr/bin/env bash
# Installs a yeah tarball into a throwaway npm prefix and checks `yeah --version`.
#
# Usage: .github/scripts/smoke-install.sh <tarball path or URL> <expected version> [attempts]
#
# A global install into a fresh prefix is what users run, and it gives a real
# copy, not a link. `attempts` (default 1) retries with a pause in between, for a
# release asset that may take a moment to become downloadable.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "usage: $0 <tarball path or URL> <expected version> [attempts]" >&2
  exit 2
fi
source="$1"
version="$2"
attempts="${3:-1}"
if [[ ! "$attempts" =~ ^[1-9][0-9]*$ ]]; then
  echo "attempts must be a positive integer, got '$attempts'" >&2
  exit 2
fi
pause_seconds=10

for ((attempt = 1; attempt <= attempts; attempt++)); do
  prefix="$(mktemp -d)"
  if npm i -g --prefix "$prefix" --no-audit --no-fund "$source" >&2; then
    out="$("$prefix/bin/yeah" --version 2>&1 || true)"
    if [[ "$out" == "$version ("* ]]; then
      echo "smoke test passed on attempt $attempt: $out"
      rm -rf "$prefix"
      exit 0
    fi
    echo "attempt $attempt: expected '$version (<sha>)', got '$out'" >&2
  else
    echo "attempt $attempt: npm could not install $source" >&2
  fi
  rm -rf "$prefix"
  if ((attempt < attempts)); then sleep "$pause_seconds"; fi
done

echo "$source did not install and answer --version after $attempts attempt(s)" >&2
exit 1
