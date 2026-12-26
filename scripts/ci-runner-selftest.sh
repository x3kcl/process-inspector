#!/usr/bin/env bash
# Selftest: which runner names ci-runner.sh accepts as slots (names from every host of the fleet).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
pattern="$(sed -n "s/^SLOT_NAME_PATTERN='\(.*\)'$/\1/p" scripts/ci-runner.sh)"
[ -n "$pattern" ] || { echo "ci-runner-selftest: SLOT_NAME_PATTERN not found"; exit 1; }
fail=0
for name in hp02-docker-s1 hp04-docker-s6 hp02vm-docker-s1 hp02vm-docker-s6 mag01-docker-s2; do
  [[ "$name" =~ $pattern ]] || { echo "FAIL a fleet slot is called foreign: $name"; fail=1; }
done
for name in hp04 hp02vm-docker laptop-docker-s1 xhp02vm-docker-s1 hp02vm-docker-s1x mag01vm-docker-s1; do
  [[ ! "$name" =~ $pattern ]] || { echo "FAIL a foreign runner is accepted: $name"; fail=1; }
done
[ "$fail" = 0 ] && echo "ci-runner-selftest: ok"
exit "$fail"
