#!/usr/bin/env bash
# Selftest for docker/docker-compose.prod.yml, the production install path (#888, docs/INSTALL.md):
# release images, the `oidc` profile behind a TLS proxy, and a Postgres whose runtime role is not
# the owner. It reads the file through `docker compose config` with a fixture env file, so it
# needs no image and starts nothing.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$ROOT/docker/docker-compose.prod.yml"
CADDYFILE="$ROOT/docker/prod/Caddyfile"
ENV_EXAMPLE="$ROOT/docker/prod/env.example"

if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  echo "SKIP prod-compose-selftest: docker compose is not installed (CI runs it)"; exit 0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# The values an operator must supply. Nothing else is set: every other variable has a default.
FIXTURE="$TMP/fixture.env"
cat >"$FIXTURE" <<'EOF'
PI_VERSION=9.9.9
PI_HOSTNAME=inspector.example.test
POSTGRES_PASSWORD=fixture-owner-password
INSPECTOR_APP_PASSWORD=fixture-app-password
INSPECTOR_OIDC_ISSUER_URI=https://idp.example.test/realms/inspector
INSPECTOR_OIDC_CLIENT_ID=fixture-client
INSPECTOR_OIDC_CLIENT_SECRET=fixture-client-secret
INSPECTOR_ACCESS_ADMIN_GROUP=fixture-access-admins
EOF

# render ENV_FILE OUT [VAR=value...] -> `docker compose config` as JSON, with a clean environment
# (only the env file and the given variables reach the interpolation)
render() {
  local envfile="$1" out="$2"; shift 2
  env -i PATH="$PATH" HOME="${HOME:-/tmp}" "$@" \
    docker compose -f "$COMPOSE" --env-file "$envfile" config --format json >"$out" 2>"$out.err"
}

# eq NAME JQ_FILTER WANT -> the filter's raw output on the rendered file equals WANT
eq() {
  local name="$1" filter="$2" want="$3" got
  got="$(jq -r "$filter" "$TMP/config.json" 2>&1)"
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: got '$got' want '$want'"; fi
}

if [ -f "$COMPOSE" ]; then ok "compose-file-exists"; else bad "compose-file-exists: docker/docker-compose.prod.yml is missing"; fi

if render "$FIXTURE" "$TMP/config.json"; then ok "renders-with-the-fixture-env"
else bad "renders-with-the-fixture-env: $(head -3 "$TMP/config.json.err" | tr '\n' ' ')"; echo '{}' >"$TMP/config.json"; fi

# benv NAME -> one environment value of the backend service
benv() { echo ".services.backend.environment.$1"; }

# --- the backend: oidc profile, behind a proxy, runtime role is not the owner ---------------------
eq "backend-profile-is-oidc-only"        "$(benv SPRING_PROFILES_ACTIVE)"            "oidc"
eq "backend-trusts-forwarded-headers"    "$(benv SERVER_FORWARD_HEADERS_STRATEGY)"   "framework"
eq "backend-runtime-role"                "$(benv INSPECTOR_DB_USER)"                 "inspector_app"
eq "backend-runtime-password"            "$(benv INSPECTOR_DB_PASSWORD)"             "fixture-app-password"
eq "flyway-migrates-as-owner"            "$(benv SPRING_FLYWAY_USER)"                "inspector"
eq "flyway-owner-password"               "$(benv SPRING_FLYWAY_PASSWORD)"            "fixture-owner-password"
eq "postgres-owner-is-inspector"         ".services.postgres.environment.POSTGRES_USER" "inspector"
eq "oidc-issuer-passed"                  "$(benv INSPECTOR_OIDC_ISSUER_URI)"         "https://idp.example.test/realms/inspector"
eq "oidc-client-id-passed"               "$(benv INSPECTOR_OIDC_CLIENT_ID)"          "fixture-client"
eq "oidc-client-secret-passed"           "$(benv INSPECTOR_OIDC_CLIENT_SECRET)"      "fixture-client-secret"
eq "access-admin-group-passed"           "$(benv INSPECTOR_SECURITY_MAPPING_ACCESSADMINGROUP)" "fixture-access-admins"

# --- required variables: no default, the render stops and names the variable -----------------------
for var in PI_VERSION PI_HOSTNAME POSTGRES_PASSWORD INSPECTOR_APP_PASSWORD \
           INSPECTOR_OIDC_ISSUER_URI INSPECTOR_OIDC_CLIENT_ID INSPECTOR_OIDC_CLIENT_SECRET \
           INSPECTOR_ACCESS_ADMIN_GROUP; do
  grep -v "^$var=" "$FIXTURE" >"$TMP/without.env"
  if render "$TMP/without.env" "$TMP/without.json"; then bad "required-$var: renders without it"
  elif grep -q "$var" "$TMP/without.json.err"; then ok "required-$var"
  else bad "required-$var: failed without naming it: $(head -2 "$TMP/without.json.err" | tr '\n' ' ')"; fi
done

# --- no dev sign-in, no demo ----------------------------------------------------------------------
if grep -qiE 'dev_?password' "$COMPOSE" 2>/dev/null; then bad "no-dev-password: $(grep -niE 'dev_?password' "$COMPOSE" | head -1)"
elif [ -f "$COMPOSE" ]; then ok "no-dev-password"; else bad "no-dev-password: no file to read"; fi
eq "no-demo-profile" '[.services[]? | (.profiles // [])[], (.environment.SPRING_PROFILES_ACTIVE // "" | split(",")[])] | map(select(. == "demo")) | length' "0"

# --- only the proxy is reachable from outside, on the opt-in bind address ---------------------------
eq "only-the-proxy-publishes-ports" '[.services // {} | to_entries[] | select((.value.ports // []) | length > 0) | .key] | join(",")' "proxy"
eq "proxy-binds-loopback-by-default" '[.services.proxy.ports[]?.host_ip] | unique | join(",")' "127.0.0.1"
eq "proxy-publishes-https-443"       '[.services.proxy.ports[]? | "\(.published):\(.target)"] | index("443:443") != null' "true"
render "$FIXTURE" "$TMP/lan.json" PI_BIND_ADDRESS=0.0.0.0
if [ "$(jq -r '[.services.proxy.ports[]?.host_ip] | unique | join(",")' "$TMP/lan.json" 2>/dev/null)" = "0.0.0.0" ]; then ok "bind-address-opt-in"; else bad "bind-address-opt-in: PI_BIND_ADDRESS=0.0.0.0 does not reach the proxy ports"; fi
if [ -f "$COMPOSE" ] && bash "$ROOT/scripts/check-compose-bind.sh" "$COMPOSE" >"$TMP/bind.out" 2>&1; then ok "check-compose-bind"; else bad "check-compose-bind: $(head -2 "$TMP/bind.out" 2>/dev/null | tr '\n' ' ')"; fi

# --- release images, pinned --------------------------------------------------------------------------
eq "backend-is-the-release-image"  ".services.backend.image"  "docker.io/x3kcl/process-inspector-bff:9.9.9"
eq "frontend-is-the-release-image" ".services.frontend.image" "docker.io/x3kcl/process-inspector-web:9.9.9"
eq "no-floating-image-tag" '[.services[]?.image | select(test(":latest$") or (contains(":") | not))] | length' "0"
if [ -f "$COMPOSE" ] && ! grep -q 'latest' "$COMPOSE"; then ok "no-latest-default"; else bad "no-latest-default: the file names 'latest' (or is missing)"; fi
render "$FIXTURE" "$TMP/ghcr.json" PI_REGISTRY=ghcr.io/x3kcl
if [ "$(jq -r '.services.backend.image' "$TMP/ghcr.json" 2>/dev/null)" = "ghcr.io/x3kcl/process-inspector-bff:9.9.9" ]; then ok "registry-override"; else bad "registry-override: PI_REGISTRY does not reach the backend image"; fi

# --- the role split: roles before the backend, grants after it ----------------------------------------
ROLES_SQL='[.volumes[]? | select(.type == "bind" and (.source | endswith("/deploy/sql/audit-roles.sql")) and .read_only == true)] | length'
eq "db-roles-mounts-the-roles-sql"   ".services[\"db-roles\"] | $ROLES_SQL"  "1"
eq "db-grants-mounts-the-roles-sql"  ".services[\"db-grants\"] | $ROLES_SQL" "1"
eq "db-roles-is-one-shot"            '.services["db-roles"].restart'  "no"
eq "db-grants-is-one-shot"           '.services["db-grants"].restart' "no"
eq "db-roles-connects-as-owner"      '.services["db-roles"].environment.PGUSER' "inspector"
eq "db-roles-sets-the-app-password"  '.services["db-roles"].environment.INSPECTOR_APP_PASSWORD' "fixture-app-password"
eq "backend-waits-for-db-roles"      '.services.backend.depends_on["db-roles"].condition' "service_completed_successfully"
eq "db-grants-waits-for-a-healthy-backend" '.services["db-grants"].depends_on.backend.condition' "service_healthy"
eq "backend-has-a-healthcheck"       '.services.backend.healthcheck.test | length > 0' "true"
if [ -f "$ROOT/deploy/sql/audit-roles.sql" ]; then ok "roles-sql-is-in-the-tree"; else bad "roles-sql-is-in-the-tree"; fi

# --- the proxy file: TLS site from the env, /api unbuffered --------------------------------------------
eq "proxy-mounts-the-caddyfile" '[.services.proxy.volumes[]? | select(.source | endswith("/docker/prod/Caddyfile")) | .target] | join(",")' "/etc/caddy/Caddyfile"
eq "proxy-gets-the-hostname"    '.services.proxy.environment.PI_HOSTNAME' "inspector.example.test"
if [ -f "$CADDYFILE" ]; then
  # shellcheck disable=SC2016  # {$PI_HOSTNAME} is Caddy's placeholder, not a shell variable
  if grep -q '{\$PI_HOSTNAME}' "$CADDYFILE"; then ok "caddyfile-site-is-the-hostname"; else bad "caddyfile-site-is-the-hostname"; fi
  # the block that routes /api/* to the backend holds `flush_interval -1`
  if awk '/\/api\/\*/ { seen = 1 } seen && /reverse_proxy[[:space:]]+backend:8080/ { inproxy = 1 }
          inproxy && /flush_interval[[:space:]]+-1/ { found = 1 } inproxy && /^[[:space:]]*}/ { inproxy = 0; seen = 0 }
          END { exit found ? 0 : 1 }' "$CADDYFILE"; then ok "caddyfile-api-unbuffered"; else bad "caddyfile-api-unbuffered: no 'flush_interval -1' in the /api reverse_proxy block"; fi
  if grep -qE 'reverse_proxy[[:space:]]+frontend:80' "$CADDYFILE"; then ok "caddyfile-serves-the-spa"; else bad "caddyfile-serves-the-spa"; fi
else
  bad "caddyfile-exists: docker/prod/Caddyfile is missing"
fi

# --- env.example: every variable of the compose file, and no secret value -------------------------------
if [ -f "$ENV_EXAMPLE" ] && [ -f "$COMPOSE" ]; then
  missing=""
  # shellcheck disable=SC2016  # a literal ${ is what the pattern looks for
  for var in $(grep -v '^[[:space:]]*#' "$COMPOSE" | grep -oE '\$\{[A-Z_][A-Z0-9_]*' | tr -d '${' | sort -u); do
    grep -qE "^#?[[:space:]]?$var=" "$ENV_EXAMPLE" || missing="$missing $var"
  done
  if [ -z "$missing" ]; then ok "env-example-names-every-variable"; else bad "env-example-names-every-variable: missing$missing"; fi
  secrets="$(grep -E '^#?[[:space:]]?[A-Z0-9_]*(PASSWORD|SECRET)[A-Z0-9_]*=.' "$ENV_EXAMPLE" || true)"
  if [ -z "$secrets" ]; then ok "env-example-holds-no-secret-value"; else bad "env-example-holds-no-secret-value: $(echo "$secrets" | cut -d= -f1 | tr '\n' ' ')"; fi
  # the example file alone is not enough to start: the required values are empty in it
  if render "$ENV_EXAMPLE" "$TMP/example.json"; then bad "env-example-does-not-start-unfilled: it renders as shipped"; else ok "env-example-does-not-start-unfilled"; fi
else
  bad "env-example-exists: docker/prod/env.example is missing"
fi

# --- the grants phase covers every table the backend writes ---------------------------------------------
# audit-roles.sql names its tables by hand and the default privilege is SELECT + INSERT only, so a
# table a migration adds stays without UPDATE and DELETE for the runtime role until someone names
# it. Every table the migrations create, except the append-only audit log and the partition
# children (they are written through their parent), must be in a full grant the `grants` phase runs.
MIGRATIONS="$ROOT/backend/src/main/resources/db/migration"
DB_ROLES="$ROOT/docker/prod/db-roles.sh"
created="$(grep -ohE '^CREATE TABLE[[:space:]]+[a-z_0-9]+' "$MIGRATIONS"/*.sql | awk '{ print $3 }' \
  | grep -vE '^audit_entry$|^audit_entry_|_default$' | sort -u)"
granted="$({ cat "$ROOT/deploy/sql/audit-roles.sql"; [ -f "$DB_ROLES" ] && sed -n '/^  grants)/,/^    ;;/p' "$DB_ROLES"; } \
  | grep -v '^[[:space:]]*--' | tr '\n' ' ' | tr ';' '\n' \
  | sed -nE 's/.*GRANT SELECT, INSERT, UPDATE, DELETE ON(.*)TO :"app_role".*/\1/p' | tr -s ', ' '\n' | grep . | sort -u)"
ungranted="$(comm -23 <(echo "$created") <(echo "$granted") | tr '\n' ' ')"
if [ "$(echo "$created" | wc -l)" -ge 20 ] && [ -z "$ungranted" ]; then ok "grants-phase-covers-every-table"
else bad "grants-phase-covers-every-table: no UPDATE/DELETE grant for the runtime role on: $ungranted"; fi
