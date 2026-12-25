#!/usr/bin/env bash
# Selftest for the example identity provider of docker/docker-compose.prod.yml (#889): the
# `keycloak` profile, its realm file, the /auth route of the proxy, and the path by which the
# backend trusts a private certificate authority. Reads the compose file through
# `docker compose config`, the realm with jq, and runs the two small shell entry points with
# stand-ins; it needs no image and starts nothing.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
# shellcheck disable=SC2016  # jq filters and stand-in scripts are single-quoted on purpose
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$ROOT/docker/docker-compose.prod.yml"
CADDYFILE="$ROOT/docker/prod/Caddyfile"
REALM="$ROOT/docker/prod/keycloak-realm.json"
MAPPING="$ROOT/docker/prod/scope-mapping.yml"
BACKEND_ENTRYPOINT="$ROOT/docker/prod/backend-entrypoint.sh"
KEYCLOAK_PIN="$ROOT/backend/src/test/resources/keycloak/Dockerfile"

if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  echo "SKIP prod-keycloak-selftest: docker compose is not installed (CI runs it)"; exit 0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

FIXTURE="$TMP/fixture.env"
cat >"$FIXTURE" <<'EOF'
PI_VERSION=9.9.9
PI_HOSTNAME=inspector.example.test
POSTGRES_PASSWORD=fixture-owner-password
INSPECTOR_APP_PASSWORD=fixture-app-password
INSPECTOR_OIDC_ISSUER_URI=https://inspector.example.test/auth/realms/inspector
INSPECTOR_OIDC_CLIENT_ID=inspector-bff
INSPECTOR_OIDC_CLIENT_SECRET=fixture-client-secret
INSPECTOR_ACCESS_ADMIN_GROUP=inspector-access-admins
EOF

# render OUT ENV_FILE [compose args...] -> `docker compose ... config` as JSON, clean environment
render() {
  local out="$1" envfile="$2"; shift 2
  env -i PATH="$PATH" HOME="${HOME:-/tmp}" \
    docker compose -f "$COMPOSE" --env-file "$envfile" "$@" config --format json >"$out" 2>"$out.err"
}

# eq NAME FILE JQ_FILTER WANT -> the filter's raw output on FILE equals WANT
eq() {
  local name="$1" file="$2" filter="$3" want="$4" got
  got="$(jq -r "$filter" "$file" 2>&1)"
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: got '$got' want '$want'"; fi
}

BASE="$TMP/base.json"; KC="$TMP/keycloak.json"
{ cat "$FIXTURE"; echo "KEYCLOAK_ADMIN_PASSWORD=fixture-keycloak-admin"; } >"$TMP/keycloak.env"
render "$BASE" "$FIXTURE" || { bad "base-renders: $(head -2 "$BASE.err" | tr '\n' ' ')"; echo '{}' >"$BASE"; }
render "$KC" "$TMP/keycloak.env" --profile keycloak || { bad "profile-renders: $(head -2 "$KC.err" | tr '\n' ' ')"; echo '{}' >"$KC"; }

# --- the service exists only under the profile, and the base stack does not need its variables ----
eq "no-keycloak-without-the-profile" "$BASE" '.services // {} | has("keycloak")' "false"
eq "base-keeps-its-services"         "$BASE" '[.services // {} | keys[]] | join(",")' "backend,db-grants,db-roles,frontend,postgres,proxy"
eq "keycloak-under-the-profile"      "$KC"   '.services // {} | has("keycloak")' "true"

# --- the same pinned image the integration test runs ------------------------------------------------
PIN="$(sed -n 's/^FROM[[:space:]]\{1,\}\([^[:space:]]*\).*/\1/p' "$KEYCLOAK_PIN" | head -1)"
case "$PIN" in quay.io/keycloak/keycloak:*) ok "pin-file-names-a-keycloak-tag" ;; *) bad "pin-file-names-a-keycloak-tag: got '$PIN'" ;; esac
eq "keycloak-image-is-the-pinned-tag" "$KC" '.services.keycloak.image' "$PIN"

# --- reachable through the proxy only; production start with the realm imported ---------------------
eq "keycloak-publishes-no-port" "$KC" '.services.keycloak.ports // [] | length' "0"
eq "only-the-proxy-publishes-ports" "$KC" '[.services // {} | to_entries[] | select((.value.ports // []) | length > 0) | .key] | join(",")' "proxy"
START="$(jq -r '[(.services.keycloak.entrypoint // [])[], (.services.keycloak.command // [])[]] | join(" ")' "$KC" 2>/dev/null)"
case "$START" in *"start --import-realm"*) ok "keycloak-starts-with-import-realm" ;; *) bad "keycloak-starts-with-import-realm: got '$START'" ;; esac
case "$START" in *start-dev*) bad "keycloak-not-in-dev-mode: start-dev" ;; *) ok "keycloak-not-in-dev-mode" ;; esac
eq "keycloak-mounts-the-realm" "$KC" '[.services.keycloak.volumes[]? | select(.type == "bind" and (.source | endswith("/docker/prod/keycloak-realm.json")) and (.target | startswith("/opt/keycloak/data/import/")) and .read_only == true)] | length' "1"
eq "keycloak-behind-the-proxy-path" "$KC" '.services.keycloak.environment.KC_HTTP_RELATIVE_PATH' "/auth"
eq "keycloak-reads-forwarded-headers" "$KC" '.services.keycloak.environment.KC_PROXY_HEADERS' "xforwarded"
eq "keycloak-gets-the-client-secret" "$KC" '.services.keycloak.environment.INSPECTOR_OIDC_CLIENT_SECRET' "fixture-client-secret"
if [ -f "$CADDYFILE" ] && awk '/handle[[:space:]]+\/auth\/\*/ { inauth = 1 } inauth && /reverse_proxy[[:space:]]+keycloak:8080/ { found = 1 }
     inauth && /^[[:space:]]*}/ { inauth = 0 } END { exit found ? 0 : 1 }' "$CADDYFILE"; then ok "caddyfile-routes-auth-to-keycloak"
else bad "caddyfile-routes-auth-to-keycloak: no 'handle /auth/*' block with 'reverse_proxy keycloak:8080'"; fi

# --- the admin password: passed through, never defaulted, and an empty one stops the start ----------
eq "admin-password-passed" "$KC" '.services.keycloak.environment.KC_BOOTSTRAP_ADMIN_PASSWORD' "fixture-keycloak-admin"
render "$TMP/nopw.json" "$FIXTURE" --profile keycloak || echo '{}' >"$TMP/nopw.json"
eq "admin-password-has-no-default" "$TMP/nopw.json" '.services.keycloak.environment.KC_BOOTSTRAP_ADMIN_PASSWORD // "" | length' "0"
# The start line is `sh -c <script>`; with an empty password it must stop before Keycloak runs.
# (`config` prints a literal dollar as two.)
SCRIPT="$(jq -r 'if (.services.keycloak.entrypoint // [])[0:2] == ["sh", "-c"] then .services.keycloak.entrypoint[2] else "" end' "$KC" 2>/dev/null | sed 's/\$\$/$/g')"
if [ -z "$SCRIPT" ]; then bad "empty-admin-password-stops-keycloak: the entrypoint is not 'sh -c <script>'"
else
  env -i PATH="$PATH" KC_BOOTSTRAP_ADMIN_PASSWORD= sh -c "$SCRIPT" >"$TMP/guard.out" 2>&1; rc=$?
  if [ "$rc" = 1 ] && grep -q KEYCLOAK_ADMIN_PASSWORD "$TMP/guard.out"; then ok "empty-admin-password-stops-keycloak"
  else bad "empty-admin-password-stops-keycloak: exit $rc, said '$(head -1 "$TMP/guard.out")'"; fi
fi

# --- the realm file -------------------------------------------------------------------------------------
if [ -f "$REALM" ] && jq -e . "$REALM" >/dev/null 2>&1; then ok "realm-parses"; else bad "realm-parses: docker/prod/keycloak-realm.json is missing or not JSON"; REALM="$TMP/empty.json"; echo '{}' >"$REALM"; fi
CLIENT='(.clients // [])[0]'
eq "realm-has-one-client"              "$REALM" '.clients // [] | length' "1"
eq "realm-client-is-confidential"      "$REALM" "$CLIENT.publicClient" "false"
eq "realm-client-id-matches-the-example" "$REALM" "$CLIENT.clientId" "inspector-bff"
# The secret is an env placeholder Keycloak resolves at import, and it is the variable the service gets.
eq "realm-client-secret-is-an-env-ref" "$REALM" "$CLIENT.secret" '${INSPECTOR_OIDC_CLIENT_SECRET}'
eq "realm-code-flow-only"              "$REALM" "[$CLIENT.standardFlowEnabled, $CLIENT.directAccessGrantsEnabled, $CLIENT.implicitFlowEnabled] | map(tostring) | join(\",\")" "true,false,false"
# One redirect URI: the BFF's callback on the origin Keycloak itself is served from. Keycloak takes
# a wildcard only at the END of a URI, so a host wildcard is not a pattern it accepts.
eq "realm-redirect-uri-is-the-callback" "$REALM" "$CLIENT.redirectUris | join(\",\")" "/login/oauth2/code/oidc"
eq "realm-redirect-uri-has-no-wildcard" "$REALM" "[($CLIENT.redirectUris // [])[], ($CLIENT.webOrigins // [])[] | select(contains(\"*\"))] | length" "0"
# The groups claim: a group-membership mapper named `groups`, short names, in a scope the client carries.
GROUPS_SCOPES='[.clientScopes[]? | select([.protocolMappers[]? | select(.protocolMapper == "oidc-group-membership-mapper" and .config["claim.name"] == "groups" and .config["full.path"] == "false" and .config["id.token.claim"] == "true")] | length > 0) | .name]'
eq "realm-has-a-groups-mapper"           "$REALM" "$GROUPS_SCOPES | length" "1"
eq "realm-client-carries-the-groups-scope" "$REALM" "${GROUPS_SCOPES}[0] as \$s | $CLIENT.defaultClientScopes // [] | index(\$s) != null" "true"
eq "realm-commits-no-user-password"      "$REALM" '[.users[]? | select((.credentials // []) | length > 0)] | length' "0"
eq "realm-commits-no-secret-literal"     "$REALM" '[.. | objects | to_entries[] | select((.key | test("secret|password"; "i")) and (.value | type == "string") and (.value | test("^\\$\\{[A-Z_]+\\}$") | not))] | length' "0"

# --- groups: the four ladder roles and the two fleet grants, in step with the mapping file ----------------
realm_groups="$(jq -r '[.groups[]?.name] | sort | join(" ")' "$REALM")"
for g in inspector-viewers inspector-responders inspector-operators inspector-admins inspector-access-admins registry-admin; do
  case " $realm_groups " in *" $g "*) ok "realm-group-$g" ;; *) bad "realm-group-$g: not in the realm ($realm_groups)" ;; esac
done
if [ -f "$MAPPING" ]; then
  for pair in inspector-viewers:VIEWER inspector-responders:RESPONDER inspector-operators:OPERATOR inspector-admins:ADMIN; do
    g="${pair%%:*}"; role="${pair##*:}"
    if awk -v g="$g" -v role="$role" '$1 == g ":" { ing = 1; next } /^  [A-Za-z]/ { ing = 0 } ing && $0 ~ "role: " role "$" { found = 1 } END { exit found ? 0 : 1 }' "$MAPPING"
    then ok "mapping-$g-is-$role"; else bad "mapping-$g-is-$role: docker/prod/scope-mapping.yml does not map it"; fi
  done
else
  bad "mapping-file-exists: docker/prod/scope-mapping.yml is missing"
fi

# --- the backend reaches the issuer behind the proxy: public name inside the stack, private CA trusted ----
eq "proxy-answers-to-the-public-name-inside" "$KC" '.services.proxy.networks.internal.aliases // [] | join(",")' "inspector.example.test"
eq "backend-waits-for-keycloak-under-the-profile" "$KC" '.services.backend.depends_on.keycloak | "\(.condition) required=\(.required)"' "service_healthy required=false"
eq "keycloak-has-a-healthcheck"       "$KC" '.services.keycloak.healthcheck.test | length > 0' "true"
CA_MOUNT='[.services.backend.volumes[]? | select(.target == "/certificates/pi-ca.crt" and .read_only == true) | .source] | join(",")'
eq "ca-mount-defaults-to-empty" "$BASE" "$CA_MOUNT" "/dev/null"
echo "PI_TLS_CA=/etc/ssl/fixture-ca.pem" | cat "$FIXTURE" - >"$TMP/ca.env"
render "$TMP/ca.json" "$TMP/ca.env" || echo '{}' >"$TMP/ca.json"
eq "ca-mount-takes-pi-tls-ca" "$TMP/ca.json" "$CA_MOUNT" "/etc/ssl/fixture-ca.pem"
eq "backend-starts-through-the-entrypoint" "$BASE" '[.services.backend.volumes[]? | select(.source | endswith("/docker/prod/backend-entrypoint.sh")) | .target] as $t | ($t | length == 1) and ((.services.backend.entrypoint // []) | index($t[0]) != null)' "true"

# The entry point itself, with stand-ins for keytool and java: PI_CA_FILE names the certificate
# (default /certificates/pi-ca.crt), the truststore copy goes to TMPDIR.
BIN="$TMP/bin"; JH="$TMP/java-home"; mkdir -p "$BIN" "$JH/lib/security" "$TMP/work"
echo "stock-truststore" >"$JH/lib/security/cacerts"
printf '#!/bin/sh\necho "keytool $*" >>"%s/calls"\n' "$TMP" >"$BIN/keytool"
printf '#!/bin/sh\necho "java $* | $JAVA_TOOL_OPTIONS" >>"%s/calls"\n' "$TMP" >"$BIN/java"
chmod +x "$BIN/keytool" "$BIN/java"
# run_entrypoint CA_FILE -> runs the entry point, leaves the stand-ins' calls in $TMP/calls
run_entrypoint() {
  : >"$TMP/calls"
  env -i PATH="$BIN:$PATH" JAVA_HOME="$JH" TMPDIR="$TMP/work" PI_CA_FILE="$1" JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75" \
    sh "$BACKEND_ENTRYPOINT" >"$TMP/entrypoint.out" 2>&1
}
if [ ! -f "$BACKEND_ENTRYPOINT" ]; then bad "backend-entrypoint-exists: docker/prod/backend-entrypoint.sh is missing"
else
  : >"$TMP/empty-ca.pem"
  run_entrypoint "$TMP/empty-ca.pem"; rc=$?
  if [ "$rc" = 0 ] && [ "$(cat "$TMP/calls")" = "java -jar app.jar | -XX:MaxRAMPercentage=75" ]; then ok "no-ca-starts-java-untouched"
  else bad "no-ca-starts-java-untouched: exit $rc, calls: $(tr '\n' ';' <"$TMP/calls") $(head -1 "$TMP/entrypoint.out")"; fi

  echo "-----BEGIN CERTIFICATE-----" >"$TMP/ca.pem"
  run_entrypoint "$TMP/ca.pem"; rc=$?
  store="$(sed -n 's/.*-Djavax\.net\.ssl\.trustStore=\([^ ]*\).*/\1/p' "$TMP/calls" | head -1)"
  if [ "$rc" = 0 ] && grep -q "^keytool -importcert .*-file $TMP/ca.pem .*-keystore $store" "$TMP/calls"; then ok "ca-is-imported-into-the-truststore"
  else bad "ca-is-imported-into-the-truststore: exit $rc, calls: $(tr '\n' ';' <"$TMP/calls")"; fi
  if [ -n "$store" ] && [ "$(cat "$store" 2>/dev/null)" = "stock-truststore" ] && [ "$(cat "$JH/lib/security/cacerts")" = "stock-truststore" ]; then ok "truststore-is-a-copy-of-the-stock-one"
  else bad "truststore-is-a-copy-of-the-stock-one: store '$store'"; fi
  if grep -q "^java -jar app.jar | -XX:MaxRAMPercentage=75 .*-Djavax.net.ssl.trustStore=" "$TMP/calls"; then ok "java-keeps-its-options-and-gets-the-truststore"
  else bad "java-keeps-its-options-and-gets-the-truststore: $(grep '^java' "$TMP/calls")"; fi

  # a certificate keytool refuses stops the start instead of running without trust
  printf '#!/bin/sh\nexit 1\n' >"$BIN/keytool"
  run_entrypoint "$TMP/ca.pem"; rc=$?
  if [ "$rc" != 0 ] && ! grep -q '^java' "$TMP/calls"; then ok "bad-ca-stops-the-start"; else bad "bad-ca-stops-the-start: exit $rc, calls: $(tr '\n' ';' <"$TMP/calls")"; fi
fi
