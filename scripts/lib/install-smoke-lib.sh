# shellcheck shell=bash
# Readiness polling for scripts/install-smoke.sh (#886). Sourced, not run.
# Selftest: scripts/install-smoke-selftest.sh.

# smoke_triage_state FILE -> prints "groups=<n> unreachable=<ids or ->"; rc 0 when the triage
# answer in FILE has at least one error group and every engine is reachable. Anything that is
# not such a JSON document (a proxy error page while the BFF starts) is "not ready", rc 1.
smoke_triage_state() {
  python3 - "$1" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
    groups = len(d["errorGroups"])
    down = [e["id"] for e in d["engines"] if not e["reachable"]]
except Exception:
    print("no triage answer yet")
    sys.exit(1)
print(f"groups={groups} unreachable={','.join(down) or '-'}")
sys.exit(0 if groups > 0 and d["engines"] and not down else 1)
PY
}

# smoke_ready BASE_URL USER:PASSWORD WORKDIR -> rc 0 when the sign-in works and the triage page
# has content; the last state is left in SMOKE_STATE for the timeout line.
smoke_ready() {
  local base="$1" cred="$2" work="$3" code
  code="$(curl -s -o /dev/null -w '%{http_code}' -u "$cred" --max-time 10 "$base/api/me" 2>/dev/null)"
  if [ "$code" != 200 ]; then SMOKE_STATE="/api/me answered ${code:-nothing}"; return 1; fi
  rm -f "$work/triage.json"
  curl -s -o "$work/triage.json" -u "$cred" --max-time 30 "$base/api/triage" 2>/dev/null || true
  # shellcheck disable=SC2034  # read by the caller
  SMOKE_STATE="$(smoke_triage_state "$work/triage.json")"
}

# smoke_wait BASE_URL USER:PASSWORD WORKDIR BUDGET_S INTERVAL_S -> polls at least once, then
# until ready (rc 0) or until BUDGET_S seconds have passed (rc 1).
smoke_wait() {
  local budget="$4" interval="$5"
  SECONDS=0
  while :; do
    smoke_ready "$1" "$2" "$3" && return 0
    [ "$SECONDS" -lt "$budget" ] || return 1
    sleep "$interval"
  done
}
