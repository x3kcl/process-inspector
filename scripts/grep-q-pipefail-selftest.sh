#!/usr/bin/env bash
# No pipe into a quiet grep in a pipefail script: grep stops at its first match, the writer can die of
# SIGPIPE, and pipefail then reports the match as a miss, at random, on a busy box (bodo/flap#5719;
# ci-lib selftest/lint.sh has the same rule). Write `grep -q P <<<"$X"` instead.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
bad=0
while IFS= read -r f; do
  grep -q pipefail "$f" || continue
  hits="$(grep -nE '^[^#]*\|[[:space:]]*grep[[:space:]]+(-[[:alnum:]]*q|--quiet)' "$f")" || continue
  echo "FAIL $f pipes into grep -q under pipefail:"; echo "$hits" | sed 's/^/  /'; bad=1
done < <(git ls-files '*.sh')
[ "$bad" = 0 ] && echo "grep-q-pipefail-selftest: PASS"
exit "$bad"
