#!/usr/bin/env bash
# Entrypoint of the process-inspector-seed image (docker/seed/Dockerfile): wait for each engine,
# then deploy the demo processes and start one instance per status arc on it (docker/seed.sh).
# REST-only — never touches engine tables.
#
#   SEED_ENGINES        whitespace-separated list of <base-url>[|<user:password>]; an entry
#                       without credentials uses SEED_CRED (default rest-admin:test)
#   SEED_WAIT_TRIES     polls of <base-url>/management/engine per engine before giving up (100)
#   SEED_WAIT_INTERVAL  seconds between two polls (3)
#
# Selftest: scripts/release-demo-profile-selftest.sh.
set -euo pipefail

SEED_SH="${SEED_SH:-$(cd "$(dirname "$0")" && pwd)/seed.sh}"
DEFAULT_CRED="${SEED_CRED:-rest-admin:test}"
TRIES="${SEED_WAIT_TRIES:-100}"
INTERVAL="${SEED_WAIT_INTERVAL:-3}"

# shellcheck disable=SC2206  # word splitting is the list format
ENGINES=(${SEED_ENGINES:-})
if [ "${#ENGINES[@]}" -eq 0 ]; then
  echo "seed: SEED_ENGINES is empty — set it to a list of <base-url>[|<user:password>]" >&2
  exit 2
fi

for entry in "${ENGINES[@]}"; do
  url="${entry%%|*}"
  cred="$DEFAULT_CRED"
  case "$entry" in *'|'*) cred="${entry#*|}" ;; esac
  echo "waiting for $url ..."
  try=1
  until curl -sf -u "$cred" -o /dev/null --max-time 5 "$url/management/engine"; do
    if [ "$try" -ge "$TRIES" ]; then
      echo "seed: $url did not answer after $TRIES tries" >&2
      exit 1
    fi
    try=$((try + 1))
    sleep "$INTERVAL"
  done
  SEED_CRED="$cred" bash "$SEED_SH" "$url"
done
echo "demo seed complete."
