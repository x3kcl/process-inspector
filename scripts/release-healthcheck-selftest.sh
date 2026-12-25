#!/usr/bin/env bash
# Selftest for the backend healthcheck of docker/docker-compose.release.yml (#942): after the
# quick-start install, `docker compose ps` must show the BFF as healthy or unhealthy, like the
# production compose file does. The check reads the file the way compose resolves it
# (`docker compose config --format json`): services.backend.healthcheck.test calls
# http://127.0.0.1:8080/actuator/health and a start_period is set (the JVM needs its start time
# before a failed probe counts). Fixture files first, the real file last, with and without the
# `demo` profile.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$ROOT/docker/docker-compose.release.yml"
URL="http://127.0.0.1:8080/actuator/health"

if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  echo "SKIP release-healthcheck-selftest: docker compose is not installed (CI runs it)"; exit 0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# verdict FILE [compose-args...] -> prints `healthy-config`, or the reason the backend
# healthcheck of that compose file is not acceptable.
verdict() {
  local file="$1"; shift
  (cd "$(dirname "$file")" && env -i PATH="$PATH" HOME="${HOME:-/}" INSPECTOR_DEV_PASSWORD=pick-one \
    docker compose -f "$(basename "$file")" "$@" config --format json) >"$TMP/config.json" 2>"$TMP/config.err" \
    || { echo "compose-config-failed: $(head -1 "$TMP/config.err")"; return; }
  python3 - "$TMP/config.json" "$URL" <<'PY'
import json, sys
backend = json.load(open(sys.argv[1])).get("services", {}).get("backend", {})
check = backend.get("healthcheck")
if not check or check.get("disable"):
    print("no-healthcheck")
elif not any(sys.argv[2] == word for word in check.get("test", [])):
    print("test-does-not-call-actuator-health: %r" % (check.get("test"),))
elif not check.get("start_period") or check["start_period"] in ("0s", "0"):
    print("no-start-period")
else:
    print("healthy-config")
PY
}

# expect NAME WANT-PREFIX FILE [compose-args...]
expect() {
  local name="$1" want="$2"; shift 2
  local got; got="$(verdict "$@")"
  case "$got" in "$want"*) ok "$name" ;; *) bad "$name: got '$got' want '$want'" ;; esac
}

# ---- 1. fixtures: the check tells a good healthcheck from the three ways to get it wrong -------
# fixture NAME HEALTHCHECK-BLOCK -> a minimal compose file with that block on the backend service
fixture() {
  mkdir -p "$TMP/$1"
  printf 'services:\n  backend:\n    image: example/bff:1\n%s' "$2" >"$TMP/$1/compose.yml"
  echo "$TMP/$1/compose.yml"
}
GOOD="    healthcheck:
      test: [\"CMD\", \"wget\", \"-qO-\", \"$URL\"]
      interval: 15s
      timeout: 5s
      retries: 5
      start_period: 60s
"
expect fixture-good-passes healthy-config "$(fixture good "$GOOD")"
expect fixture-without-healthcheck-fails no-healthcheck "$(fixture none "")"
expect fixture-disabled-healthcheck-fails no-healthcheck "$(fixture disabled "    healthcheck:
      disable: true
")"
expect fixture-other-url-fails test-does-not-call-actuator-health "$(fixture other-url "${GOOD//actuator\/health/api\/me}")"
expect fixture-without-start-period-fails no-start-period "$(fixture no-start "${GOOD/      start_period: 60s
/}")"

# ---- 2. the real file, as a reader runs it -----------------------------------------------------
expect release-compose-backend-healthcheck healthy-config "$COMPOSE"
expect release-compose-backend-healthcheck-demo-profile healthy-config "$COMPOSE" --profile demo
