#!/usr/bin/env bash
# Selftest for the `demo` profile of docker/docker-compose.release.yml (#885): a first user who
# has only the downloaded compose file gets two seeded Flowable engines with
#   docker compose -f docker-compose.release.yml --profile demo up -d
# and nothing changes for a user who does not ask for the profile. It also pins the seed image's
# entrypoint (docker/seed/entrypoint.sh, with a stubbed curl and seed script) and that both
# publish workflows build the seed image for both registries.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$ROOT/docker/docker-compose.release.yml"
ENTRY="$ROOT/docker/seed/entrypoint.sh"

if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  echo "SKIP release-demo-profile-selftest: docker compose is not installed (CI runs it)"; exit 0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# ---- 1. the compose file, resolved the way a reader runs it -----------------------------------
# the directory a reader ends up with after the curl line: the compose file and nothing else
DIR="$TMP/download"; mkdir "$DIR"
cp "$COMPOSE" "$DIR/"

# cfg OUT [VAR=value...] [-- compose-args...] -> `docker compose config` as JSON, in an empty
# environment plus the given variables. Compose arguments (the profile) follow a `--`.
cfg() {
  local out="$1"; shift
  local vars=() args=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do vars+=("$1"); shift; done
  [ $# -gt 0 ] && shift
  args=("$@")
  (cd "$DIR" && env -i PATH="$PATH" HOME="${HOME:-/}" INSPECTOR_DEV_PASSWORD=pick-one "${vars[@]+"${vars[@]}"}" \
    docker compose -f docker-compose.release.yml "${args[@]+"${args[@]}"}" config --format json) \
    >"$TMP/$out.json" 2>"$TMP/$out.err" || echo '{"services":{}}' >"$TMP/$out.json"
}

cfg demo -- --profile demo
cfg plain
cfg custom PI_REGISTRY=ghcr.io/x3kcl PI_VERSION=1.2.3 ENGINE_A_PASSWORD=pa ENGINE_B_PASSWORD=pb \
  INSPECTOR_ENGINE_A_BASE_URL=http://mine:9/x -- --profile demo

python3 - "$TMP" <<'PY' || FAIL=1
import json, sys
tmp = sys.argv[1]
load = lambda n: json.load(open(f"{tmp}/{n}.json"))["services"]
demo, plain, custom = load("demo"), load("plain"), load("custom")
failed = 0
def check(name, got, want):
    global failed
    if got == want:
        print(f"ok   {name}")
    else:
        print(f"FAIL {name}: got {got!r} want {want!r}")
        failed = 1

A = "http://engine-a:8080/flowable-rest/service"
B = "http://engine-b:8080/flowable-rest/service"
EXTRA = ["engine-a", "engine-b", "seed"]
env = lambda svcs, s: svcs.get(s, {}).get("environment", {})

check("demo-profile-services", sorted(demo), ["backend", "engine-a", "engine-b", "frontend", "postgres", "seed"])
check("no-profile-services", sorted(plain), ["backend", "frontend", "postgres"])
for s in EXTRA:
    svc = demo.get(s, {})
    check(f"{s}-only-in-demo-profile", svc.get("profiles"), ["demo"])
    check(f"{s}-publishes-no-port", svc.get("ports"), None)
    check(f"{s}-internal-network-only", sorted(svc.get("networks", {})), ["internal"])
check("only-the-ui-publishes-a-port", sorted(s for s, v in demo.items() if v.get("ports")), ["frontend"])
for s in ("engine-a", "engine-b"):
    check(f"{s}-is-flowable-rest", demo.get(s, {}).get("image", "").split(":")[0], "flowable/flowable-rest")
    check(f"{s}-admin-user", env(demo, s).get("FLOWABLE_REST_APP_ADMIN_USER-ID"), "rest-admin")

seed = demo.get("seed", {})
check("seed-has-no-volumes", seed.get("volumes"), None)
check("seed-image-default", seed.get("image"), "docker.io/x3kcl/process-inspector-seed:latest")
check("seed-image-follows-registry-and-version", custom.get("seed", {}).get("image"),
      "ghcr.io/x3kcl/process-inspector-seed:1.2.3")
check("seed-waits-for-both-engines", sorted(seed.get("depends_on", {})), ["engine-a", "engine-b"])
check("seed-runs-once", seed.get("restart"), "no")
check("seed-engines-default", env(demo, "seed").get("SEED_ENGINES", "").split(),
      [f"{A}|rest-admin:test", f"{B}|rest-admin:test"])

check("backend-engine-a-url", env(demo, "backend").get("INSPECTOR_ENGINE_A_BASE_URL"), A)
check("backend-engine-b-url", env(demo, "backend").get("INSPECTOR_ENGINE_B_BASE_URL"), B)
check("backend-engine-url-same-without-profile", env(plain, "backend").get("INSPECTOR_ENGINE_A_BASE_URL"), A)
check("backend-engine-url-override-wins", env(custom, "backend").get("INSPECTOR_ENGINE_A_BASE_URL"), "http://mine:9/x")
check("backend-does-not-need-the-engines", sorted(plain.get("backend", {}).get("depends_on", {})), ["postgres"])

# one password per engine, shared by the engine, the BFF and the seed
check("engine-a-password-default", env(demo, "engine-a").get("FLOWABLE_REST_APP_ADMIN_PASSWORD"), "test")
check("engine-a-password-custom", env(custom, "engine-a").get("FLOWABLE_REST_APP_ADMIN_PASSWORD"), "pa")
check("engine-b-password-custom", env(custom, "engine-b").get("FLOWABLE_REST_APP_ADMIN_PASSWORD"), "pb")
check("backend-password-custom", [env(custom, "backend").get(k) for k in ("ENGINE_A_PASSWORD", "ENGINE_B_PASSWORD")], ["pa", "pb"])
check("seed-engines-custom", env(custom, "seed").get("SEED_ENGINES", "").split(),
      [f"{A}|rest-admin:pa", f"{B}|rest-admin:pb"])
sys.exit(failed)
PY

# has NAME FILE FIXED-STRING
has() { if grep -qF -- "$3" "$2" 2>/dev/null; then ok "$1"; else bad "$1: ${2#"$ROOT"/} lacks '$3'"; fi; }

# the image line as written: both knobs keep their defaults in the file a reader downloads
# shellcheck disable=SC2016
has seed-image-line "$COMPOSE" 'image: ${PI_REGISTRY:-docker.io/x3kcl}/process-inspector-seed:${PI_VERSION:-latest}'

if bash "$ROOT/scripts/check-compose-bind.sh" "$COMPOSE" >"$TMP/bind.out" 2>&1; then ok compose-bind-check
else bad "compose-bind-check: $(cat "$TMP/bind.out")"; fi

# ---- 2. the seed image's entrypoint, with a stubbed curl and a stubbed seed script -------------
# SEED_ENGINES is a whitespace-separated list of `<base-url>[|<user:password>]`. For each entry
# the entrypoint polls <base-url>/management/engine, then runs the seed script for that URL.
mkdir "$TMP/bin"
cat >"$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
cred="" url=""
while [ $# -gt 0 ]; do
  case "$1" in -u) cred="$2"; shift ;; http*) url="$1" ;; esac; shift
done
echo "curl $cred $url" >>"$FIX/calls"
left="$(cat "$FIX/curl-fails" 2>/dev/null || echo 0)"
if [ "$left" -gt 0 ]; then echo $((left - 1)) >"$FIX/curl-fails"; exit 22; fi
exit 0
STUB
cat >"$TMP/bin/seed-stub.sh" <<'STUB'
#!/usr/bin/env bash
echo "seed ${SEED_CRED:-} $1" >>"$FIX/calls"
[ ! -f "$FIX/seed-fails" ]
STUB
chmod +x "$TMP/bin/curl" "$TMP/bin/seed-stub.sh"

# entry NAME WANT_EXIT CURL_FAILS SEED_ENGINES [VAR=value...] -> runs the entrypoint against the stubs
entry() {
  local name="$1" want="$2" fails="$3" engines="$4"; shift 4
  : >"$TMP/calls"; echo "$fails" >"$TMP/curl-fails"
  env FIX="$TMP" PATH="$TMP/bin:$PATH" SEED_SH="$TMP/bin/seed-stub.sh" SEED_WAIT_INTERVAL=0 \
    SEED_ENGINES="$engines" "$@" bash "$ENTRY" >"$TMP/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got want $want"; sed 's/^/     /' "$TMP/$name.out"; fi
}
# calls NAME LINES... -> the stubs were called exactly like this, in this order
calls() {
  local name="$1"; shift
  if [ "$(cat "$TMP/calls")" = "$(printf '%s\n' "$@")" ]; then ok "$name"
  else bad "$name: calls were"; sed 's/^/     /' "$TMP/calls"; fi
}

UA=http://a:8080/svc UB=http://b:8080/svc

# waits for an engine that is not up yet, then seeds each engine with its own credentials; an
# entry without credentials uses the flowable-rest default account
rm -f "$TMP/seed-fails"
entry waits-then-seeds 0 2 "$UA|rest-admin:pa $UB"
calls waits-then-seeds-calls \
  "curl rest-admin:pa $UA/management/engine" \
  "curl rest-admin:pa $UA/management/engine" \
  "curl rest-admin:pa $UA/management/engine" \
  "seed rest-admin:pa $UA" \
  "curl rest-admin:test $UB/management/engine" \
  "seed rest-admin:test $UB"
has waits-then-seeds-says-done "$TMP/waits-then-seeds.out" 'demo seed complete'

# an engine that never answers ends the wait: SEED_WAIT_TRIES polls, exit 1, nothing seeded
entry gives-up-after-the-tries 1 99 "$UA $UB" SEED_WAIT_TRIES=3
calls gives-up-calls \
  "curl rest-admin:test $UA/management/engine" \
  "curl rest-admin:test $UA/management/engine" \
  "curl rest-admin:test $UA/management/engine"
has gives-up-names-the-engine "$TMP/gives-up-after-the-tries.out" "$UA"

# the boundary: the engine answers on the last allowed poll
entry answers-on-the-last-try 0 2 "$UA" SEED_WAIT_TRIES=3
calls answers-on-the-last-try-calls \
  "curl rest-admin:test $UA/management/engine" \
  "curl rest-admin:test $UA/management/engine" \
  "curl rest-admin:test $UA/management/engine" \
  "seed rest-admin:test $UA"

# a failed seed stops the run: the second engine is not touched, the exit code is not 0
touch "$TMP/seed-fails"
entry seed-failure-stops 1 0 "$UA $UB"
calls seed-failure-stops-calls \
  "curl rest-admin:test $UA/management/engine" \
  "seed rest-admin:test $UA"
rm -f "$TMP/seed-fails"

# no engine list is a usage error, not a silent success
entry empty-engine-list 2 0 ""
calls empty-engine-list-calls ""

# ---- 3. the image and its publication ----------------------------------------------------------
DOCKERFILE="$ROOT/docker/seed/Dockerfile"
has dockerfile-copies-the-seed-script "$DOCKERFILE" 'COPY seed.sh '
has dockerfile-copies-the-processes   "$DOCKERFILE" 'COPY processes'
has dockerfile-copies-the-entrypoint  "$DOCKERFILE" 'COPY seed/entrypoint.sh '
has dockerfile-sets-the-entrypoint    "$DOCKERFILE" 'ENTRYPOINT ['

for wf in release publish-edge; do
  f="$ROOT/.github/workflows/$wf.yml"
  # shellcheck disable=SC2016
  has "$wf-seed-on-ghcr"       "$f" 'ghcr.io/${{ github.repository }}-seed'
  has "$wf-seed-on-docker-hub" "$f" 'docker.io/x3kcl/process-inspector-seed'
  has "$wf-seed-build-step"    "$f" 'id: build-seed'
  has "$wf-seed-dockerfile"    "$f" 'file: docker/seed/Dockerfile'
  has "$wf-seed-digest-line"   "$f" 'steps.build-seed.outputs.digest'
done
has dockerhub-overview-synced "$ROOT/.github/workflows/dockerhub-readme.yml" 'repository: x3kcl/process-inspector-seed'
has dockerhub-overview-file   "$ROOT/.github/workflows/dockerhub-readme.yml" 'readme-filepath: ./docker/dockerhub/process-inspector-seed.md'
if [ -s "$ROOT/docker/dockerhub/process-inspector-seed.md" ]; then ok dockerhub-overview-exists
else bad "dockerhub-overview-exists: docker/dockerhub/process-inspector-seed.md is missing or empty"; fi

# ---- 4. the README quick start leads with the demo profile -------------------------------------
first="$(grep -F 'docker compose -f docker-compose.release.yml' "$ROOT/README.md" | head -1)"
case "$first" in
  *'docker compose -f docker-compose.release.yml --profile demo up -d'*) ok readme-demo-command-first ;;
  *) bad "readme-demo-command-first: the first release-compose command in README.md is: $first" ;;
esac
