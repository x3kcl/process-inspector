#!/usr/bin/env bash
# install-smoke.sh demo|prod — start the PUBLISHED images the way a first user does and prove the
# result is a working install.
#
#   demo (#886)  the release compose file alone in an empty directory, `--profile demo` (two
#                engines and the seed image), then wait until the sign-in works and the triage
#                page shows at least one error group with every engine reachable.
#   prod (#920)  docs/INSTALL.md with the Keycloak example: the production bundle
#                (scripts/prod-bundle.sh) extracted into an empty directory, an env file, a
#                throwaway CA and server certificate, `--profile keycloak`. Then wait until
#                /api/me answers 401 without a session, the OIDC redirect points at the realm, a
#                smoke user signs in through the Keycloak form, /api/triage answers (no error
#                group is asked for: this stack has no engine), and the runtime database role
#                has its grants but may not delete audit rows.
#
#   PI_VERSION=sha-abc1234 bash scripts/install-smoke.sh demo
#
# Reads: PI_VERSION / PI_REGISTRY (passed through to the compose file, which has the defaults),
#   PI_CI_SLOT (compose project pi-smoke-s<slot> or pi-smoke-prod-s<slot>, default 1) and
#   PI_E2E_PORT (host ports are the first free ones in the 20 ports from there, default 4173) so
#   two runner slots can run it at once, INSTALL_SMOKE_BUDGET (seconds to wait, default 600),
#   INSTALL_SMOKE_INTERVAL (seconds between polls, default 5), INSTALL_SMOKE_PULL (compose pull
#   policy, default always; `missing` to try images that exist only locally). `prod` also reads
#   RUNNER_TEMP: its files are bind-mounted into containers, so on a runner that drives the
#   host's docker daemon they must lie on a path the host has too; and INSTALL_SMOKE_PROJECT,
#   another compose project name for a run by hand next to the runners.
# Exit: 0 working install; 1 not working (a TIMEOUT line and the container logs say why);
#   2 usage. The stack and its volumes are removed on every path.
# Selftests: scripts/install-smoke-selftest.sh (demo), scripts/install-smoke-prod-selftest.sh.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/install-smoke-lib.sh
. "$ROOT/scripts/lib/install-smoke-lib.sh"

if [ $# -ne 1 ] || { [ "$1" != demo ] && [ "$1" != prod ]; }; then
  echo "usage: install-smoke.sh demo|prod" >&2
  exit 2
fi
MODE="$1"
BUDGET="${INSTALL_SMOKE_BUDGET:-600}"

# set by the mode: WORK, PROJECT and the compose() wrapper
WORK=""
cleanup() {
  local rc=$?
  compose down -v >/dev/null 2>&1
  [ -z "$WORK" ] || rm -rf "$WORK"
  exit "$rc"
}

fail() {
  echo "$1"
  echo "──────── container logs (last 200 lines each) ────────"
  compose logs --no-color --tail 200 2>&1
  exit 1
}

# ---- prod: the bundle, the Keycloak example, TLS, the role split ---------------------------------
if [ "$MODE" = prod ]; then
  PROJECT="${INSTALL_SMOKE_PROJECT:-pi-smoke-prod-s${PI_CI_SLOT:-1}}"
  HOST=inspector.smoke.test
  HTTPS_PORT="$("$ROOT/scripts/free-port.sh" "${PI_E2E_PORT:-4173}" 20)" || exit 1
  HTTP_PORT="$("$ROOT/scripts/free-port.sh" "${PI_E2E_PORT:-4173}" 20 "$HTTPS_PORT")" || exit 1
  # compose prefers the process environment over the env file: the file below must win
  unset PI_HOSTNAME PI_BIND_ADDRESS PI_HTTPS_PORT PI_HTTP_PORT PI_TLS PI_TLS_DIR PI_TLS_CA \
    POSTGRES_PASSWORD INSPECTOR_APP_PASSWORD INSPECTOR_OIDC_ISSUER_URI INSPECTOR_OIDC_CLIENT_ID \
    INSPECTOR_OIDC_CLIENT_SECRET INSPECTOR_ACCESS_ADMIN_GROUP KEYCLOAK_ADMIN_PASSWORD KEYCLOAK_ADMIN_USER

  WORK="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pi-smoke-prod.XXXXXX")" || exit 1
  BUNDLE="$WORK/process-inspector-prod"
  compose() {
    (cd "$BUNDLE" 2>/dev/null && docker compose -p "$PROJECT" -f docker/docker-compose.prod.yml \
      --env-file docker/prod/.env --profile keycloak "$@")
  }
  trap cleanup EXIT
  trap 'exit 130' INT TERM # a cancelled job still tears its stack down

  # INSTALL.md step 2: what a reader has after the download, and nothing else
  if ! { bash "$ROOT/scripts/prod-bundle.sh" "$WORK/process-inspector-prod.tar.gz" >/dev/null \
    && tar -xzf "$WORK/process-inspector-prod.tar.gz" -C "$WORK" \
    && rm "$WORK/process-inspector-prod.tar.gz"; }; then
    echo "FAIL the production bundle could not be built and extracted"; exit 1
  fi

  # a throwaway CA and a server certificate for the name, the "your own files" way of step 3
  smoke_tls "$WORK/tls" "$HOST" || { echo "FAIL openssl could not make the CA and the certificate"; exit 1; }

  # INSTALL.md steps 3 and 4b: the env file. Every secret is random per run.
  DB_OWNER_PW="$(smoke_secret)"; DB_APP_PW="$(smoke_secret)"; CLIENT_SECRET="$(smoke_secret)"
  KC_ADMIN_PW="$(smoke_secret)"; USER_PW="$(smoke_secret)"
  ( umask 077
    cat >"$BUNDLE/docker/prod/.env" <<ENV
PI_HOSTNAME=$HOST
PI_HTTPS_PORT=$HTTPS_PORT
PI_HTTP_PORT=$HTTP_PORT
PI_TLS=/etc/caddy/tls/server.crt /etc/caddy/tls/server.key
PI_TLS_DIR=$WORK/tls
PI_TLS_CA=$WORK/tls/ca.crt
POSTGRES_PASSWORD=$DB_OWNER_PW
INSPECTOR_APP_PASSWORD=$DB_APP_PW
INSPECTOR_OIDC_ISSUER_URI=https://$HOST:$HTTPS_PORT/auth/realms/inspector
INSPECTOR_OIDC_CLIENT_ID=inspector-bff
INSPECTOR_OIDC_CLIENT_SECRET=$CLIENT_SECRET
INSPECTOR_ACCESS_ADMIN_GROUP=inspector-access-admins
KEYCLOAK_ADMIN_PASSWORD=$KC_ADMIN_PW
ENV
  )

  echo "install-smoke: project $PROJECT, https://$HOST:$HTTPS_PORT (HTTP port $HTTP_PORT), images ${PI_REGISTRY:-<compose default>} : ${PI_VERSION:-<compose default>}"
  # returns once the backend is healthy: it waits for Keycloak, the grants step waits for it
  compose up -d --pull "${INSTALL_SMOKE_PULL:-always}" || fail "FAIL docker compose up did not start the stack"

  # The realm has no users (INSTALL.md step 4b): one smoke user. inspector-viewers gives it the
  # role that may read the triage page (a user without any role gets 403 there), so a 200 also
  # proves that the groups claim reaches the scope mapping.
  if ! { compose exec -T keycloak /opt/keycloak/bin/kcadm.sh config credentials \
    --server http://127.0.0.1:8080/auth --realm master --user admin --password "$KC_ADMIN_PW" >/dev/null 2>&1 \
    && compose exec -T keycloak /opt/keycloak/bin/kcadm.sh create users -r inspector \
      -s username=smoke -s enabled=true -s emailVerified=true -s email=smoke@smoke.test \
      -s firstName=Smoke -s lastName=User -s 'groups=["/inspector-viewers","/inspector-access-admins"]' \
      -s "credentials=[{\"type\":\"password\",\"value\":\"$USER_PW\",\"temporary\":false}]" >/dev/null 2>&1; }; then
    fail "FAIL kcadm.sh could not create the smoke user in the realm inspector"
  fi

  # the runtime role: psql inside the postgres container, over TCP so the password is checked
  app_psql() {
    compose exec -T -e PGPASSWORD="$DB_APP_PW" postgres \
      psql -X -At -h 127.0.0.1 -U inspector_app -d inspector -v VERBOSITY=sqlstate -c "$1" 2>&1
  }
  prod_ready() {
    smoke_prod_ready "https://$HOST:$HTTPS_PORT" "$WORK/tls/ca.crt" smoke "$USER_PW" "$WORK" || return 1
    local got
    # the grants step ran: a table the migrations added after the first release is writable
    got="$(app_psql "SELECT has_table_privilege('incident', 'DELETE')")"
    if [ "$got" != t ]; then SMOKE_STATE="inspector_app has no DELETE on incident yet (grants step): ${got:-no answer}"; return 1; fi
    # and the audit log is not: the grant layer refuses (42501), not the trigger
    got="$(app_psql "DELETE FROM audit_entry")"
    if ! grep -q 42501 <<<"$got"; then SMOKE_STATE="DELETE on audit_entry as inspector_app was not refused with 42501: ${got:-no answer}"; return 1; fi
    SMOKE_STATE="$SMOKE_STATE, inspector_app: grants applied, audit_entry append-only"
  }

  SECONDS=0
  while :; do
    if prod_ready; then echo "OK   working install after ${SECONDS}s ($SMOKE_STATE)"; exit 0; fi
    [ "$SECONDS" -lt "$BUDGET" ] || fail "TIMEOUT no working install after ${BUDGET}s: $SMOKE_STATE"
    sleep "${INSTALL_SMOKE_INTERVAL:-5}"
  done
fi

# ---- demo ------------------------------------------------------------------------------------------
PROJECT="pi-smoke-s${PI_CI_SLOT:-1}"
PI_HTTP_PORT="$("$ROOT/scripts/free-port.sh" "${PI_E2E_PORT:-4173}" 20)" || exit 1
INSPECTOR_DEV_PASSWORD="smoke-$RANDOM$RANDOM"
export PI_HTTP_PORT INSPECTOR_DEV_PASSWORD

# what a reader has after the download: the compose file and nothing else
WORK="$(mktemp -d)"
mkdir "$WORK/download"
cp "$ROOT/docker/docker-compose.release.yml" "$WORK/download/"
compose() { docker compose -p "$PROJECT" -f "$WORK/download/docker-compose.release.yml" --profile demo "$@"; }
trap cleanup EXIT
trap 'exit 130' INT TERM # a cancelled job still tears its stack down

echo "install-smoke: project $PROJECT, UI port $PI_HTTP_PORT, images ${PI_REGISTRY:-<compose default>} : ${PI_VERSION:-<compose default>}"
compose up -d --pull "${INSTALL_SMOKE_PULL:-always}" || fail "FAIL docker compose up did not start the stack"

if smoke_wait "http://127.0.0.1:$PI_HTTP_PORT" "operator:$INSPECTOR_DEV_PASSWORD" "$WORK" "$BUDGET" "${INSTALL_SMOKE_INTERVAL:-5}"; then
  echo "OK   working install after ${SECONDS}s ($SMOKE_STATE)"
else
  fail "TIMEOUT no working install after ${BUDGET}s: $SMOKE_STATE"
fi
