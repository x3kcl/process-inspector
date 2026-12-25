#!/usr/bin/env bash
# Selftest: the README's "tested against Flowable ..." badge names exactly the engine versions
# the dev/CI harness runs. The badge is static text, so this check is what keeps it honest:
# add or drop a `flowable/flowable-rest` image in docker/docker-compose.dev.yml and the badge
# must follow. It reads the compose file, not ci.yml: a compose profile with no CI leg is not
# caught here. Fixture cases first, the real tree last.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

# major.minor of every flowable-rest image in a compose file, one per line, sorted, unique
harness_versions() {
  sed -nE 's/^[[:space:]]*image:[[:space:]]*flowable\/flowable-rest:([0-9]+\.[0-9]+)\..*$/\1/p' "$1" | sort -uV
}

# versions named in the badge URL (the part after `tested%20against-`), sorted, unique
badge_versions() {
  grep -F 'tested%20against' "$1" | grep -oE 'tested%20against-[^) ]*' | sed 's/%20/ /g; s/%7C/|/g' | grep -oE '[0-9]+\.[0-9]+' | sort -uV
}

# check README COMPOSE -> 0 when exactly one badge line exists and its versions equal the harness set
check() {
  local readme="$1" compose="$2" lines want got
  lines="$(grep -cF 'tested%20against' "$readme")"
  if [ "$lines" != 1 ]; then echo "     $lines line(s) contain 'tested%20against' in $readme, want exactly 1"; return 1; fi
  want="$(harness_versions "$compose" | paste -sd' ')"
  got="$(badge_versions "$readme" | paste -sd' ')"
  if [ -z "$want" ]; then echo "     no flowable/flowable-rest image found in $compose"; return 1; fi
  if [ "$want" != "$got" ]; then echo "     badge names [$got], harness runs [$want]"; return 1; fi
}

# case_ NAME WANT_EXIT README_TEXT -> fixture compose with 6.3.1, 6.8.0 (twice) and 7.1.0
printf '%s\n' 'services:' '  a:' '    image: flowable/flowable-rest:6.8.0' '  b:' '    image: flowable/flowable-rest:6.8.0' \
  '  c:' '    image: flowable/flowable-rest:7.1.0' '  d:' '    image: flowable/flowable-rest:6.3.1' \
  '  db:' '    image: postgres:16.4' >"$TMP/compose.yml"
case_() {
  local name="$1" want="$2"; shift 2
  printf '%s\n' "$@" >"$TMP/$name.md"
  check "$TMP/$name.md" "$TMP/compose.yml" >"$TMP/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name: exit $got want $want"; cat "$TMP/$name.out"; FAIL=1; fi
}
badge() { echo "[![tested against Flowable](https://img.shields.io/badge/tested%20against-Flowable%20$1-blue)](https://example.invalid/ci)"; }

case_ matches            0 '# Title' "$(badge '6.3%20%7C%206.8%20%7C%207.1')" 'text'
case_ order-is-free      0 "$(badge '7.1%20%7C%206.3%20%7C%206.8')"
case_ version-missing    1 "$(badge '6.3%20%7C%206.8')"
case_ version-extra      1 "$(badge '6.3%20%7C%206.8%20%7C%207.1%20%7C%208.0')"
case_ no-badge           1 '# Title' 'Tested against Flowable 6.3, 6.8, 7.1'
case_ two-badge-lines    1 "$(badge '6.3%20%7C%206.8%20%7C%207.1')" "$(badge '6.3%20%7C%206.8%20%7C%207.1')"
# the alt text does not count: only the badge URL is what a reader sees rendered
case_ alt-text-only      1 '[![tested against Flowable 6.3 6.8 7.1](https://img.shields.io/badge/tested%20against-Flowable%206.3-blue)](x)'
# the finding says what differs
grep -q 'badge names \[6.3 6.8\], harness runs \[6.3 6.8 7.1\]' "$TMP/version-missing.out" && echo "ok   finding-names-both-sets" \
  || { echo "FAIL finding-names-both-sets: $(cat "$TMP/version-missing.out")"; FAIL=1; }

# the real tree
if check "$ROOT/README.md" "$ROOT/docker/docker-compose.dev.yml" >"$TMP/real.out" 2>&1; then
  echo "ok   real-tree ($(harness_versions "$ROOT/docker/docker-compose.dev.yml" | paste -sd' '))"
else echo "FAIL real-tree"; cat "$TMP/real.out"; FAIL=1; fi
