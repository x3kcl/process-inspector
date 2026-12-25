#!/usr/bin/env bash
# Offline selftest for scripts/install-smoke.sh (#886): the install smoke starts the published
# images the way a first user does (the release compose file alone, `--profile demo`) and waits
# until the UI's API answers and the triage page has content. `docker` and `curl` are stubs on
# PATH that log every call; scripts/free-port.sh is the real one.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SMOKE="$ROOT/scripts/install-smoke.sh"

T="$(mktemp -d)"
FAIL=0
LISTENER=""
trap '[ -z "$LISTENER" ] || kill "$LISTENER" 2>/dev/null; rm -rf "$T"; [ "$FAIL" = 0 ] || exit 1' EXIT
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

mkdir "$T/bin"
# docker: logs the arguments; on `up` also the variables compose would read and what lies next
# to the compose file. `up` fails when $FIX/up-fails exists.
cat >"$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >>"$FIX/calls"
file="" verb=""
prev=""
for a in "$@"; do
  [ "$prev" = "-f" ] && file="$a"
  case "$a" in up|down|logs|pull|config) verb="$a" ;; esac
  prev="$a"
done
if [ "$verb" = up ]; then
  {
    echo "PI_VERSION=${PI_VERSION-<unset>}"
    echo "PI_REGISTRY=${PI_REGISTRY-<unset>}"
    echo "PI_HTTP_PORT=${PI_HTTP_PORT-<unset>}"
    echo "INSPECTOR_DEV_PASSWORD=${INSPECTOR_DEV_PASSWORD-<unset>}"
  } >"$FIX/up-env"
  ls -A "$(dirname "$file")" >"$FIX/up-dir"
  [ ! -f "$FIX/up-fails" ] || exit 1
fi
exit 0
STUB
# curl: /api/me answers the code in $FIX/me-code; /api/triage serves $FIX/triage-early.json for
# the first $FIX/early-polls calls and $FIX/triage.json after that. Understands -o, -w and -f.
cat >"$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
out="" cred="" url="" code_wanted=0 strict=0
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -u) cred="$2"; shift ;;
    -w) code_wanted=1; shift ;;
    --max-time|--connect-timeout) shift ;;
    http*) url="$1" ;;
    -*f*) strict=1 ;;
  esac
  shift
done
echo "curl $cred $url" >>"$FIX/calls"
code=200 body='{}'
case "$url" in
  */api/me) code="$(cat "$FIX/me-code")"; body='{"username":"operator"}' ;;
  */api/triage)
    left="$(cat "$FIX/early-polls")"
    if [ "$left" -gt 0 ]; then echo $((left - 1)) >"$FIX/early-polls"; body="$(cat "$FIX/triage-early.json")"
    else body="$(cat "$FIX/triage.json")"; fi ;;
  *) code=404 ;;
esac
if [ -n "$out" ]; then printf '%s' "$body" >"$out"; else printf '%s' "$body"; fi
[ "$code_wanted" = 0 ] || printf '%s' "$code"
[ "$strict" = 1 ] && [ "$code" != 200 ] && exit 22
exit 0
STUB
chmod +x "$T/bin/docker" "$T/bin/curl"

ENGINES_UP='"engines":[{"id":"engine-a","reachable":true},{"id":"engine-b","reachable":true}]'
READY="{$ENGINES_UP,\"errorGroups\":[{\"total\":6}]}"
EMPTY="{$ENGINES_UP,\"errorGroups\":[]}"
ONE_DOWN='{"engines":[{"id":"engine-a","reachable":true},{"id":"engine-b","reachable":false}],"errorGroups":[{"total":3}]}'

# a port block nothing listens on, so the real free-port.sh has a known answer
BASE="$("$ROOT/scripts/free-port.sh" 47310 200 2>/dev/null)"

# run NAME WANT_EXIT ME_CODE EARLY_POLLS EARLY_JSON FINAL_JSON [VAR=value...] [-- args...]
# Default arguments: `demo`. The budget is generous and the interval 0 unless a case sets them.
run() {
  local name="$1" want="$2"; shift 2
  echo "$1" >"$T/me-code"; echo "$2" >"$T/early-polls"
  printf '%s' "$3" >"$T/triage-early.json"; printf '%s' "$4" >"$T/triage.json"; shift 4
  : >"$T/calls"; rm -f "$T/up-env" "$T/up-dir"
  local vars=() args=(demo)
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do vars+=("$1"); shift; done
  if [ $# -gt 0 ]; then shift; args=("$@"); fi
  env -u PI_REGISTRY -u PI_VERSION -u PI_CI_SLOT -u PI_HTTP_PORT -u INSPECTOR_DEV_PASSWORD \
    FIX="$T" PATH="$T/bin:$PATH" PI_E2E_PORT="$BASE" INSTALL_SMOKE_BUDGET=30 INSTALL_SMOKE_INTERVAL=0 \
    "${vars[@]+"${vars[@]}"}" bash "$SMOKE" "${args[@]+"${args[@]}"}" >"$T/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got want $want"; sed 's/^/     /' "$T/$name.out"; fi
}
# called NAME REGEX -> some logged call matches; not_called NAME REGEX -> none does
called()     { if grep -qE -- "$2" "$T/calls"; then ok "$1"; else bad "$1: no call matches '$2' in:"; sed 's/^/     /' "$T/calls"; fi; }
not_called() { if grep -qE -- "$2" "$T/calls"; then bad "$1: a call matches '$2':"; grep -E -- "$2" "$T/calls" | sed 's/^/     /'; else ok "$1"; fi; }
# upenv NAME KEY WANT -> the variable compose saw at `up`
upenv() {
  local got; got="$(sed -n "s/^$2=//p" "$T/up-env" 2>/dev/null)"
  if [ "$got" = "$3" ]; then ok "$1"; else bad "$1: $2 was '${got}' want '$3'"; fi
}
count() { grep -cE -- "$1" "$T/calls"; }
torn_down() { called "$1" "^docker compose .*-p $2 .*--profile demo .*down -v"; }

# ---- the good run: ready on the first poll ------------------------------------------------------
run ready-at-once 0 200 0 "$EMPTY" "$READY" PI_CI_SLOT=7 PI_VERSION=sha-abc1234 PI_REGISTRY=ghcr.io/x3kcl
called  up-in-the-slot-project "^docker compose .*-p pi-smoke-s7 .*--profile demo .*up -d"
if [ "$(cat "$T/up-dir" 2>/dev/null)" = "docker-compose.release.yml" ]; then ok compose-file-alone-in-its-directory
else bad "compose-file-alone-in-its-directory: the directory holds: $(cat "$T/up-dir" 2>/dev/null | tr '\n' ' ')"; fi
upenv version-passed-through  PI_VERSION  sha-abc1234
upenv registry-passed-through PI_REGISTRY ghcr.io/x3kcl
upenv port-is-the-free-slot-port PI_HTTP_PORT "$BASE"
PW="$(sed -n 's/^INSPECTOR_DEV_PASSWORD=//p' "$T/up-env" 2>/dev/null)"
if [ -n "$PW" ] && [ "$PW" != "<unset>" ]; then ok sign-in-password-set; else bad "sign-in-password-set: '$PW'"; fi
called  me-polled-as-operator     "^curl operator:$PW http://127\.0\.0\.1:$BASE/api/me\$"
called  triage-polled-as-operator "^curl operator:$PW http://127\.0\.0\.1:$BASE/api/triage\$"
torn_down torn-down-after-success pi-smoke-s7
not_called no-logs-on-success "^docker compose .* logs"
if grep -q '^TIMEOUT' "$T/ready-at-once.out"; then bad "no-timeout-line-on-success: $(grep '^TIMEOUT' "$T/ready-at-once.out")"; else ok no-timeout-line-on-success; fi

# ---- defaults: slot 1, the registry left to the compose file's own default ----------------------
run defaults 0 200 0 "$EMPTY" "$READY"
called default-slot-project "^docker compose .*-p pi-smoke-s1 .*up -d"
upenv  registry-unset-by-default PI_REGISTRY "<unset>"

# ---- the port: the first free one at or after the slot's PI_E2E_PORT ----------------------------
python3 -c '
import socket, sys, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8); time.sleep(120)' "$BASE" &
LISTENER=$!
for _ in $(seq 1 50); do (exec 3<>"/dev/tcp/127.0.0.1/$BASE") 2>/dev/null && break; sleep 0.1; done
NEXT="$("$ROOT/scripts/free-port.sh" "$BASE" 20 2>/dev/null)"
run port-taken 0 200 0 "$EMPTY" "$READY"
if [ "$NEXT" != "$BASE" ]; then ok port-fixture-is-taken; else bad "port-fixture-is-taken: $BASE still looks free"; fi
upenv  moves-past-a-taken-port PI_HTTP_PORT "$NEXT"
called polls-the-port-it-picked "^curl operator:[^ ]+ http://127\.0\.0\.1:$NEXT/api/triage\$"
kill "$LISTENER" 2>/dev/null; wait "$LISTENER" 2>/dev/null; LISTENER=""

# ---- waiting: not ready for three polls, then ready --------------------------------------------
run ready-after-three-empty-polls 0 200 3 "$EMPTY" "$READY"
if [ "$(count '/api/triage$')" = 4 ]; then ok polls-until-ready
else bad "polls-until-ready: $(count '/api/triage$') triage polls, want 4"; fi
torn_down torn-down-after-a-wait pi-smoke-s1

# ---- timeout: triage stays empty past the budget ------------------------------------------------
run triage-stays-empty 1 200 0 "$EMPTY" "$EMPTY" INSTALL_SMOKE_BUDGET=0
if grep -q '^TIMEOUT' "$T/triage-stays-empty.out"; then ok timeout-line
else bad "timeout-line: no line starts with TIMEOUT in:"; sed 's/^/     /' "$T/triage-stays-empty.out"; fi
called    logs-printed-on-timeout "^docker compose .*-p pi-smoke-s1 .*logs"
torn_down torn-down-after-timeout pi-smoke-s1

# groups alone are not enough: an engine the BFF cannot reach is not a working install
run engine-unreachable 1 200 0 "$ONE_DOWN" "$ONE_DOWN" INSTALL_SMOKE_BUDGET=0
torn_down torn-down-after-unreachable-engine pi-smoke-s1

# a triage answer that is not JSON (nginx up, BFF still starting) is "not ready", not a crash
run triage-not-json-then-ready 0 200 2 '<html>502 Bad Gateway</html>' "$READY"

# the sign-in never works: no triage content can rescue that
run sign-in-refused 1 401 0 "$READY" "$READY" INSTALL_SMOKE_BUDGET=0
torn_down torn-down-after-refused-sign-in pi-smoke-s1

# ---- `up` itself fails (an image that does not exist): exit 1, logs, still torn down ------------
touch "$T/up-fails"
run up-fails 1 200 0 "$READY" "$READY"
rm -f "$T/up-fails"
not_called no-poll-after-failed-up "^curl "
called    logs-printed-after-failed-up "^docker compose .* logs"
torn_down torn-down-after-failed-up pi-smoke-s1

# ---- usage: an unknown mode or no mode exits 2 and starts nothing -------------------------------
run unknown-mode 2 200 0 "$READY" "$READY" -- bogus
if [ -s "$T/calls" ]; then bad "unknown-mode-starts-nothing: $(cat "$T/calls")"; else ok unknown-mode-starts-nothing; fi
if grep -q '^usage:' "$T/unknown-mode.out"; then ok unknown-mode-prints-usage; else bad "unknown-mode-prints-usage: $(cat "$T/unknown-mode.out")"; fi
run no-mode 2 200 0 "$READY" "$READY" --
if [ -s "$T/calls" ]; then bad "no-mode-starts-nothing: $(cat "$T/calls")"; else ok no-mode-starts-nothing; fi

# ---- the publish workflows run it against the images they just pushed ---------------------------
# line_of FILE FIXED-STRING -> the first line number holding the string, empty when absent
line_of() { grep -nF -- "$2" "$1" | head -1 | cut -d: -f1; }
# step_order NAME FILE EARLIER LATER -> both strings are there, EARLIER first
step_order() {
  local a b; a="$(line_of "$2" "$3")"; b="$(line_of "$2" "$4")"
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"
  else bad "$1: ${2#"$ROOT"/} has '$3' at line ${a:-none} and '$4' at line ${b:-none}"; fi
}
EDGE="$ROOT/.github/workflows/publish-edge.yml"
REL="$ROOT/.github/workflows/release.yml"
RUN_LINE='run: bash scripts/install-smoke.sh demo'
# shellcheck disable=SC2016
{
step_order edge-smoke-after-the-seed-push "$EDGE" 'id: build-seed' "$RUN_LINE"
step_order edge-smoke-after-the-digests   "$EDGE" 'name: Record digests' "$RUN_LINE"
step_order edge-smoke-uses-the-sha-tag    "$EDGE" 'PI_VERSION: sha-${{ steps.src.outputs.short }}' "$RUN_LINE"
step_order release-smoke-after-the-seed-push "$REL" 'id: build-seed' "$RUN_LINE"
step_order release-smoke-uses-the-image-tag  "$REL" 'PI_VERSION: ${{ env.IMAGE_VERSION }}' "$RUN_LINE"
# a red smoke stops the release: the step comes before the GitHub Release is created
step_order release-smoke-before-the-release  "$REL" "$RUN_LINE" 'name: GitHub Release'
}
