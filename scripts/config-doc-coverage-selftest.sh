#!/usr/bin/env bash
# Selftest for `scripts/config-doc.sh --require-descriptions` (#940): the configuration reference
# may not list a key without a description. The flag fails with exit 1 and names every such key.
#
# Fixture cases first, the real tree last. The real-tree case needs a built backend and is
# skipped without one (the lint job has none; the unit job runs the check itself).
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GEN="$ROOT/scripts/config-doc.sh"
REAL_META="$ROOT/backend/target/classes/META-INF/spring-configuration-metadata.json"

TMP="$(mktemp -d)"
FAIL=0
PASSED=0
FAILED=0
trap 'rm -rf "$TMP"; echo "$PASSED passed, $FAILED failed"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; PASSED=$((PASSED + 1)); }
bad() { echo "FAIL $1"; FAIL=1; FAILED=$((FAILED + 1)); }

# expect_exit <case> <wanted exit code> <args of config-doc.sh...>; output lands in $TMP/out.log
expect_exit() {
  local name="$1" want="$2" rc
  shift 2
  bash "$GEN" "$@" >"$TMP/out.log" 2>&1
  rc=$?
  if [ "$rc" = "$want" ]; then ok "$name"; else bad "$name: exit $rc, wanted $want: $(head -2 "$TMP/out.log" | tr '\n' ' ')"; fi
}

# --- 1. a complete fixture passes, and the page is written ------------------------------------------
cat >"$TMP/complete.json" <<'JSON'
{
  "properties": [
    { "name": "inspector.reveal.max-per-minute", "type": "java.lang.Integer", "description": "Reveals per user and minute.", "defaultValue": 10 },
    { "name": "inspector.audit.ticket-id-pattern", "type": "java.lang.String", "description": "Regex a ticket id must match." }
  ]
}
JSON
expect_exit "complete-fixture-exits-0" 0 --require-descriptions "$TMP/complete.json" "$TMP/complete.md"
# shellcheck disable=SC2016  # backticks are Markdown here, not a command substitution
if grep -qF '| `inspector.reveal.max-per-minute` | `Integer` | `10` | Reveals per user and minute. |' "$TMP/complete.md" 2>/dev/null
then ok "complete-fixture-writes-the-page"
else bad "complete-fixture-writes-the-page: the row of inspector.reveal.max-per-minute is not in the page"; fi
expect_exit "complete-fixture-with-check-exits-0" 0 --check --require-descriptions "$TMP/complete.json" "$TMP/complete.md"

# --- 2. keys without a description: exit 1, every key named, nothing written -----------------------
# One key has no description, one has an empty one, one has only blanks; a key outside inspector.*
# is not part of the page and does not count.
cat >"$TMP/gaps.json" <<'JSON'
{
  "properties": [
    { "name": "inspector.reveal.max-per-minute", "type": "java.lang.Integer", "description": "Reveals per user and minute." },
    { "name": "inspector.bulk.stagger-ms", "type": "java.lang.Integer" },
    { "name": "inspector.heat.sample-size", "type": "java.lang.Integer", "description": "" },
    { "name": "inspector.heat.max-sample-size", "type": "java.lang.Integer", "description": "  " },
    { "name": "server.port", "type": "java.lang.Integer" }
  ]
}
JSON
expect_exit "missing-description-exits-1" 1 --require-descriptions "$TMP/gaps.json" "$TMP/gaps.md"
for key in inspector.bulk.stagger-ms inspector.heat.sample-size inspector.heat.max-sample-size; do
  if grep -qF "$key" "$TMP/out.log"; then ok "missing-description-names-$key"
  else bad "missing-description-names-$key: $(head -3 "$TMP/out.log" | tr '\n' ' ')"; fi
done
if grep -qE 'inspector\.reveal\.max-per-minute|server\.port' "$TMP/out.log"; then
  bad "missing-description-names-only-the-gaps: a described or foreign key is named"
else ok "missing-description-names-only-the-gaps"; fi
if [ ! -e "$TMP/gaps.md" ]; then ok "missing-description-writes-no-page"
else bad "missing-description-writes-no-page: a page was written"; fi

# without the flag the same metadata still renders (the flag is what refuses)
expect_exit "gaps-without-the-flag-exit-0" 0 "$TMP/gaps.json" "$TMP/gaps-plain.md"
expect_exit "missing-description-with-check-exits-1" 1 --check --require-descriptions "$TMP/gaps.json" "$TMP/gaps-plain.md"

# --- 3. the real tree: every key described, the committed page current -----------------------------
if [ -f "$REAL_META" ]; then
  expect_exit "real-tree-every-key-has-a-description" 0 --check --require-descriptions
else
  echo "skip real-tree-every-key-has-a-description: no built backend ($REAL_META is absent)"
fi
