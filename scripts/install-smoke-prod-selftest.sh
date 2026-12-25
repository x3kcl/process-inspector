#!/usr/bin/env bash
# Offline selftest for `scripts/install-smoke.sh prod` (#920, #893): the install smoke of the
# production path. It starts docs/INSTALL.md with the Keycloak example the way a user without a
# clone does (the bundle of scripts/prod-bundle.sh, an env file, a certificate from a throwaway
# CA, `--profile keycloak`) and is content only when the OIDC sign-in works through the TLS proxy
# and the runtime database role cannot delete audit rows.
#
# `docker` and `curl` are stubs on PATH that log every call; the curl stub plays the proxy, the
# BFF and the Keycloak form with a cookie jar. scripts/free-port.sh, scripts/prod-bundle.sh, git,
# tar and openssl are the real ones. Mode `demo` is scripts/install-smoke-selftest.sh.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SMOKE="$ROOT/scripts/install-smoke.sh"
LIB="$ROOT/scripts/lib/install-smoke-lib.sh"

T="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$T"; [ "$FAIL" = 0 ] || exit 1' EXIT
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

mkdir "$T/bin" "$T/runner-temp" "$T/tmp"

# docker: logs the arguments. On `up` it keeps what compose would read: the env file, the
# process environment, the file tree around the compose file and the certificate directory.
# `up` fails when $FIX/up-fails exists, kcadm.sh when $FIX/kcadm-fails exists. A psql call
# answers from $FIX/psql-grant (the has_table_privilege question) or $FIX/psql-delete.
cat >"$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >>"$FIX/calls"
file="" envfile="" verb="" prev=""
for a in "$@"; do
  [ "$prev" = "-f" ] && file="$a"
  [ "$prev" = "--env-file" ] && envfile="$a"
  if [ -z "$verb" ]; then case "$a" in up|down|logs|pull|config|exec|ps) verb="$a" ;; esac; fi
  prev="$a"
done
case "$verb" in
  up)
    cp "$envfile" "$FIX/up-env" 2>/dev/null || : >"$FIX/up-env"
    {
      echo "PI_VERSION=${PI_VERSION-<unset>}"
      echo "PI_REGISTRY=${PI_REGISTRY-<unset>}"
      echo "PI_HOSTNAME=${PI_HOSTNAME-<unset>}"
      echo "PI_HTTP_PORT=${PI_HTTP_PORT-<unset>}"
      echo "PI_HTTPS_PORT=${PI_HTTPS_PORT-<unset>}"
      echo "POSTGRES_PASSWORD=${POSTGRES_PASSWORD-<unset>}"
    } >"$FIX/up-procenv"
    root="$(cd "$(dirname "$file")/.." 2>/dev/null && pwd)"
    echo "$root" >"$FIX/up-root"
    (cd "$root" && find . -type f | sed 's|^\./||' | sort) >"$FIX/up-tree"
    tlsdir="$(sed -n 's/^PI_TLS_DIR=//p' "$FIX/up-env")"
    rm -rf "$FIX/up-tls"; cp -r "$tlsdir" "$FIX/up-tls" 2>/dev/null
    ca="$(sed -n 's/^PI_TLS_CA=//p' "$FIX/up-env")"
    cp "$ca" "$FIX/up-ca.crt" 2>/dev/null
    [ ! -f "$FIX/up-fails" ] || exit 1
    ;;
  exec)
    case "$*" in
      *kcadm.sh*) [ ! -f "$FIX/kcadm-fails" ] || exit 1 ;;
      *psql*has_table_privilege*) cat "$FIX/psql-grant" ;;
      *psql*"DELETE FROM audit_entry"*) cat "$FIX/psql-delete"; grep -q '^DELETE' "$FIX/psql-delete" || exit 1 ;;
    esac
    ;;
esac
exit 0
STUB

# curl: one origin, https://<name>:<port>. A call without --cacert or without a --resolve for
# that origin to 127.0.0.1 fails like a real one would (unknown CA, unknown name): code 000.
#   /api/me                      200 with a session cookie in the jar, else $FIX/me-anon-code;
#                                the first $FIX/early-polls calls without a session answer 502
#   /oauth2/authorization/oidc   302 to $FIX/redirect-path; with -L the page $FIX/login.html
#   the form's action URL        POST username + password: writes the session cookie into the
#                                jar unless $FIX/form-refuses exists. The action URL must arrive
#                                with its HTML entities decoded.
#   /api/triage                  with a session: $FIX/triage-code and $FIX/triage.json; else 401
cat >"$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
out="" fmt="" jar_in="" jar_out="" cacert="" resolve="" url="" follow=0 data=()
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -w) fmt="$2"; shift ;;
    -b) jar_in="$2"; shift ;;
    -c) jar_out="$2"; shift ;;
    --cacert) cacert="$2"; shift ;;
    --resolve) resolve="$2"; shift ;;
    --data-urlencode|-d|--data) data+=("$2"); shift ;;
    --max-time|--connect-timeout|-H|-X) shift ;;
    -L|--location) follow=1 ;;
    http*) url="$1" ;;
  esac
  shift
done
echo "curl cacert=$cacert resolve=$resolve follow=$follow data=${data[*]-} $url" >>"$FIX/calls"
origin="$(printf '%s' "$url" | sed -E 's|^(https?://[^/]+).*|\1|')"
path="${url#"$origin"}"
session=0
[ -n "$jar_in" ] && [ -f "$jar_in" ] && grep -q 'PI_SESSION' "$jar_in" && session=1
code=404 body='' redirect=''
if [ -z "$cacert" ] || [ ! -s "$cacert" ] || [ "$resolve" != "${origin#https://}:127.0.0.1" ] || [ "${origin#https://}" = "$origin" ]; then
  code=000
else
  case "$path" in
    /api/me)
      if [ "$session" = 1 ]; then code=200; body='{"username":"smoke"}'
      else
        left="$(cat "$FIX/early-polls")"
        if [ "$left" -gt 0 ]; then echo $((left - 1)) >"$FIX/early-polls"; code=502; body='<html>502</html>'
        else code="$(cat "$FIX/me-anon-code")"; fi
      fi ;;
    /oauth2/authorization/oidc)
      if [ "$follow" = 1 ]; then
        code=200; body="$(sed "s|@ORIGIN@|$origin|g" "$FIX/login.html")"
        [ -z "$jar_out" ] || echo "AUTH_SESSION_ID" >>"$jar_out"
      else code=302; redirect="$origin$(cat "$FIX/redirect-path")"; fi ;;
    "/auth/realms/inspector/login-actions/authenticate?session_code=abc&execution=e1&tab_id=t1")
      code=200
      user="" pass=""
      for d in "${data[@]-}"; do case "$d" in username=*) user="${d#username=}" ;; password=*) pass="${d#password=}" ;; esac; done
      echo "$user" >"$FIX/form-user"; echo "$pass" >"$FIX/form-password"
      if [ ! -f "$FIX/form-refuses" ] && [ -n "$user" ] && [ -n "$pass" ] && [ -f "$jar_in" ] && grep -q AUTH_SESSION_ID "$jar_in" && [ -n "$jar_out" ]; then
        echo "PI_SESSION" >>"$jar_out"
      fi ;;
    /api/triage)
      if [ "$session" = 1 ]; then code="$(cat "$FIX/triage-code")"; body="$(cat "$FIX/triage.json")"; else code=401; fi ;;
  esac
fi
if [ -n "$out" ]; then printf '%s' "$body" >"$out"; else printf '%s' "$body"; fi
case "$fmt" in
  *http_code*) printf '%s' "$code" ;;
  *redirect_url*) printf '%s' "$redirect" ;;
esac
[ "$code" != 000 ] || exit 60
exit 0
STUB
chmod +x "$T/bin/docker" "$T/bin/curl"

LOGIN_PAGE='<html><body><form id="kc-locale" action="@ORIGIN@/auth/realms/inspector/locale"></form>
<form id="kc-form-login" onsubmit="login.disabled = true; return true;" action="@ORIGIN@/auth/realms/inspector/login-actions/authenticate?session_code=abc&amp;execution=e1&amp;tab_id=t1" method="post">
<input name="username"/><input name="password" type="password"/></form></body></html>'
TRIAGE_EMPTY='{"engines":[],"errorGroups":[]}'

# a port block nothing listens on, so the real free-port.sh has a known answer
BASE="$("$ROOT/scripts/free-port.sh" 47610 200 2>/dev/null)"

# run NAME WANT_EXIT [VAR=value...]   Fixture files are reset to the good answers first; a case
# changes them through `fx FILE CONTENT` BEFORE calling run with KEEP=1.
reset_fixture() {
  echo 0 >"$T/early-polls"; echo 401 >"$T/me-anon-code"
  echo "/auth/realms/inspector/protocol/openid-connect/auth?response_type=code&client_id=inspector-bff" >"$T/redirect-path"
  printf '%s' "$LOGIN_PAGE" >"$T/login.html"
  echo 200 >"$T/triage-code"; printf '%s' "$TRIAGE_EMPTY" >"$T/triage.json"
  echo t >"$T/psql-grant"; echo 'ERROR:  42501' >"$T/psql-delete"
  rm -f "$T/up-fails" "$T/kcadm-fails" "$T/form-refuses"
}
fx() { printf '%s\n' "$2" >"$T/$1"; }
KEEP=0
run() {
  local name="$1" want="$2"; shift 2
  [ "$KEEP" = 1 ] || reset_fixture
  KEEP=0
  : >"$T/calls"; rm -rf "$T/up-env" "$T/up-procenv" "$T/up-root" "$T/up-tree" "$T/up-tls" "$T/up-ca.crt" "$T/form-user" "$T/form-password"
  env -u PI_REGISTRY -u PI_VERSION -u PI_CI_SLOT -u PI_HTTP_PORT -u PI_HTTPS_PORT -u PI_HOSTNAME -u PI_TLS -u PI_TLS_DIR \
    -u PI_TLS_CA -u PI_BIND_ADDRESS -u POSTGRES_PASSWORD -u INSPECTOR_APP_PASSWORD -u RUNNER_TEMP -u INSTALL_SMOKE_PULL \
    -u INSTALL_SMOKE_PROJECT \
    FIX="$T" PATH="$T/bin:$PATH" TMPDIR="$T/tmp" PI_E2E_PORT="$BASE" INSTALL_SMOKE_BUDGET=30 INSTALL_SMOKE_INTERVAL=0 \
    "$@" bash "$SMOKE" prod >"$T/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got want $want"; sed 's/^/     /' "$T/$name.out"; fi
}
called()     { if grep -qE -- "$2" "$T/calls"; then ok "$1"; else bad "$1: no call matches '$2' in:"; sed 's/^/     /' "$T/calls"; fi; }
not_called() { if grep -qE -- "$2" "$T/calls"; then bad "$1: a call matches '$2':"; grep -E -- "$2" "$T/calls" | sed 's/^/     /'; else ok "$1"; fi; }
# val KEY -> the value in the env file compose read at `up`
val() { sed -n "s/^$1=//p" "$T/up-env" 2>/dev/null; }
is()  { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: got '$2' want '$3'"; fi; }
torn_down() { called "$1" "^docker compose .*-p $2 .*--profile keycloak .*down -v"; }
work_removed() {
  local root; root="$(cat "$T/up-root" 2>/dev/null)"
  if [ -n "$root" ] && [ ! -e "$root" ] && [ ! -e "$(dirname "$root")" ]; then ok "$1"; else bad "$1: '${root:-no work directory seen}' is still there"; fi
}
# refused NAME FRAGMENT -> the run before printed a TIMEOUT line that names the reason
refused() {
  if grep -qF -- "$2" <<<"$(grep -E '^TIMEOUT' "$T/$1.out")"; then ok "$1-says-why"
  else bad "$1-says-why: no TIMEOUT line with '$2' in:"; sed 's/^/     /' "$T/$1.out" | head -5; fi
}

# ---- the good run ---------------------------------------------------------------------------------
run ready-at-once 0 PI_CI_SLOT=7 PI_VERSION=sha-abc1234 PI_REGISTRY=ghcr.io/x3kcl RUNNER_TEMP="$T/runner-temp" \
  PI_HOSTNAME=stale.example PI_HTTP_PORT=1 PI_HTTPS_PORT=2 POSTGRES_PASSWORD=stale
if grep -q '^OK ' "$T/ready-at-once.out"; then ok ok-line; else bad "ok-line: no line starts with OK in:"; sed 's/^/     /' "$T/ready-at-once.out"; fi
called up-in-the-slot-project-with-keycloak "^docker compose .*-p pi-smoke-prod-s7 .*--profile keycloak .*up -d"
called up-reads-an-env-file "^docker compose .*--env-file [^ ]+ .*up -d"

# what a reader has after the download: the extracted bundle plus the env file, nothing else
bash "$ROOT/scripts/prod-bundle.sh" "$T/bundle.tar.gz" >/dev/null 2>&1
WANT_TREE="$({ tar -tzf "$T/bundle.tar.gz" 2>/dev/null | grep -v '/$' | sed 's|^process-inspector-prod/||'; echo docker/prod/.env; } | sort)"
is work-tree-is-the-extracted-bundle-and-the-env-file "$(cat "$T/up-tree" 2>/dev/null)" "$WANT_TREE"
case "$(cat "$T/up-root" 2>/dev/null)" in
  "$T/runner-temp"/*/process-inspector-prod) ok work-dir-is-under-runner-temp ;;
  *) bad "work-dir-is-under-runner-temp: the bundle was extracted to '$(cat "$T/up-root" 2>/dev/null)', want $T/runner-temp/<dir>/process-inspector-prod" ;;
esac

# images: passed through the process environment; everything else comes from the env file
procenv() { sed -n "s/^$1=//p" "$T/up-procenv" 2>/dev/null; }
is version-passed-through  "$(procenv PI_VERSION)"  sha-abc1234
is registry-passed-through "$(procenv PI_REGISTRY)" ghcr.io/x3kcl
stale=""
for k in PI_HOSTNAME PI_HTTP_PORT PI_HTTPS_PORT POSTGRES_PASSWORD; do
  p="$(procenv "$k")"
  [ "$p" = "<unset>" ] || [ "$p" = "$(val "$k")" ] || stale="$stale $k=$p"
done
if [ -z "$stale" ]; then ok a-stale-environment-does-not-override-the-env-file; else bad "a-stale-environment-does-not-override-the-env-file:$stale"; fi

# ports: both from the slot block, different
HTTPS="$(val PI_HTTPS_PORT)"; HTTP="$(val PI_HTTP_PORT)"; NAME="$(val PI_HOSTNAME)"
is https-port-is-the-free-slot-port "$HTTPS" "$BASE"
if [ -n "$HTTP" ] && [ "$HTTP" != "$HTTPS" ] && [ "$HTTP" -gt "$BASE" ] && [ "$HTTP" -lt $((BASE + 20)) ]; then ok http-port-is-another-port-of-the-slot-block
else bad "http-port-is-another-port-of-the-slot-block: PI_HTTP_PORT='$HTTP' PI_HTTPS_PORT='$HTTPS' block $BASE..$((BASE + 19))"; fi
if [ -n "$NAME" ]; then ok hostname-set; else bad "hostname-set: PI_HOSTNAME is empty"; fi

# TLS: the "own files" way of INSTALL.md with a throwaway CA
read -r CRT KEY <<<"$(val PI_TLS)"
case "$CRT $KEY" in
  "/etc/caddy/tls/"*" /etc/caddy/tls/"*) ok tls-names-two-files-in-the-mounted-directory ;;
  *) bad "tls-names-two-files-in-the-mounted-directory: PI_TLS='$(val PI_TLS)'" ;;
esac
CRT_FILE="$T/up-tls/${CRT#/etc/caddy/tls/}"; KEY_FILE="$T/up-tls/${KEY#/etc/caddy/tls/}"
if [ -s "$CRT_FILE" ] && [ -s "$KEY_FILE" ] && [ -s "$T/up-ca.crt" ]; then ok tls-files-exist-at-up
else bad "tls-files-exist-at-up: PI_TLS_DIR='$(val PI_TLS_DIR)' PI_TLS='$(val PI_TLS)' PI_TLS_CA='$(val PI_TLS_CA)'"; fi
if openssl verify -CAfile "$T/up-ca.crt" "$CRT_FILE" >/dev/null 2>&1 && ! openssl verify -CAfile "$CRT_FILE" "$CRT_FILE" >/dev/null 2>&1; then ok server-certificate-is-signed-by-the-ca
else bad "server-certificate-is-signed-by-the-ca: openssl verify -CAfile <PI_TLS_CA> <certificate> fails, or the certificate is self-signed"; fi
if grep -q 'does match' <<<"$(openssl x509 -in "$CRT_FILE" -noout -checkhost "$NAME" 2>/dev/null)"; then ok server-certificate-is-for-the-hostname
else bad "server-certificate-is-for-the-hostname: the certificate does not match '$NAME'"; fi
if [ "$(openssl x509 -in "$CRT_FILE" -noout -pubkey 2>/dev/null | openssl sha256)" = "$(openssl pkey -in "$KEY_FILE" -pubout 2>/dev/null | openssl sha256)" ]; then ok server-key-belongs-to-the-certificate
else bad "server-key-belongs-to-the-certificate"; fi

# the Keycloak example of INSTALL.md step 4b
is issuer-is-the-realm-behind-the-proxy "$(val INSPECTOR_OIDC_ISSUER_URI)" "https://$NAME:$HTTPS/auth/realms/inspector"
is client-id            "$(val INSPECTOR_OIDC_CLIENT_ID)"     inspector-bff
is access-admin-group   "$(val INSPECTOR_ACCESS_ADMIN_GROUP)" inspector-access-admins

# secrets: set, different from each other
SECRETS_1="$(for k in POSTGRES_PASSWORD INSPECTOR_APP_PASSWORD INSPECTOR_OIDC_CLIENT_SECRET KEYCLOAK_ADMIN_PASSWORD; do val "$k"; done; cat "$T/form-password" 2>/dev/null)"
if [ "$(grep -c . <<<"$SECRETS_1")" = 5 ] && [ "$(sort -u <<<"$SECRETS_1" | grep -c .)" = 5 ]; then ok five-secrets-set-and-distinct
else bad "five-secrets-set-and-distinct: $(grep -c . <<<"$SECRETS_1") set, $(sort -u <<<"$SECRETS_1" | grep -c .) distinct"; fi
short="$(awk 'length($0) < 16' <<<"$SECRETS_1" | grep -c .)"
is no-secret-shorter-than-16-characters "$short" 0

# the smoke user: created with kcadm.sh inside the keycloak container, signs in through the form
called smoke-user-created-with-kcadm "^docker compose .*-p pi-smoke-prod-s7 .* exec .*keycloak .*kcadm\.sh create users .*-r inspector"
called smoke-user-is-an-access-admin "kcadm\.sh create users .*inspector-access-admins"
called smoke-user-may-read-triage    "kcadm\.sh create users .*inspector-viewers"
FORM_USER="$(cat "$T/form-user" 2>/dev/null)"; FORM_PW="$(cat "$T/form-password" 2>/dev/null)"
if [ -n "$FORM_USER" ] && grep -qF "username=$FORM_USER" <<<"$(grep -E 'kcadm\.sh create users' "$T/calls")"; then ok form-user-is-the-created-user
else bad "form-user-is-the-created-user: the form got '$FORM_USER'"; fi
if [ -n "$FORM_PW" ] && grep -qF "$FORM_PW" <<<"$(grep -E 'kcadm\.sh' "$T/calls")"; then ok form-password-is-the-one-set-with-kcadm
else bad "form-password-is-the-one-set-with-kcadm"; fi

# the browser's path, through the TLS proxy under its name
O="https://$NAME:$HTTPS"
OE="$(printf '%s' "$O" | sed 's/[.]/\\./g')"
called me-asked-without-a-session   "^curl .* follow=0 data= $OE/api/me\$"
called oidc-redirect-read           "^curl .* follow=0 data= $OE/oauth2/authorization/oidc\$"
called form-posted-to-its-action    "^curl .* follow=1 data=.*username=.* $OE/auth/realms/inspector/login-actions/authenticate\?session_code=abc&execution=e1&tab_id=t1\$"
called triage-asked                 "^curl .* $OE/api/triage\$"
plain="$(grep '^curl ' "$T/calls" | grep -cvE "^curl cacert=$(val PI_TLS_CA) resolve=$NAME:$HTTPS:127\.0\.0\.1 ")"
is every-curl-call-trusts-only-the-ca-and-resolves-the-name-locally "$plain" 0

# the role split: asked as inspector_app with its password
called delete-on-audit-entry-probed-as-the-runtime-role "^docker compose .*-p pi-smoke-prod-s7 .* exec .*postgres .*psql .*-U inspector_app .*DELETE FROM audit_entry"
if grep -qF "$(val INSPECTOR_APP_PASSWORD)" <<<"$(grep -E 'psql .*DELETE FROM audit_entry' "$T/calls")"; then ok probe-uses-the-runtime-password
else bad "probe-uses-the-runtime-password"; fi

torn_down torn-down-after-success pi-smoke-prod-s7
work_removed work-directory-removed-after-success
not_called no-logs-on-success "^docker compose .* logs"

# ---- a second run: other secrets, default slot, work under TMPDIR ---------------------------------
run defaults 0 PI_VERSION=sha-abc1234
called default-slot-project "^docker compose .*-p pi-smoke-prod-s1 .*up -d"
SECRETS_2="$(for k in POSTGRES_PASSWORD INSPECTOR_APP_PASSWORD INSPECTOR_OIDC_CLIENT_SECRET KEYCLOAK_ADMIN_PASSWORD; do val "$k"; done; cat "$T/form-password" 2>/dev/null)"
reused="$(comm -12 <(sort <<<"$SECRETS_1") <(sort <<<"$SECRETS_2") | grep -c .)"
if [ "$(grep -c . <<<"$SECRETS_2")" = 5 ] && [ "$reused" = 0 ]; then ok secrets-are-new-on-every-run
else bad "secrets-are-new-on-every-run: $reused of 5 values were used by the run before"; fi
case "$(cat "$T/up-root" 2>/dev/null)" in
  "$T/tmp"/*/process-inspector-prod) ok work-dir-is-under-tmpdir-without-a-runner ;;
  *) bad "work-dir-is-under-tmpdir-without-a-runner: '$(cat "$T/up-root" 2>/dev/null)'" ;;
esac
called pull-policy-default-always "^docker compose .*up -d .*--pull always"
run pull-missing 0 INSTALL_SMOKE_PULL=missing
called pull-policy-passed "^docker compose .*up -d .*--pull missing"

# ---- waiting: the proxy answers 502 while the backend starts --------------------------------------
reset_fixture; fx early-polls 3; KEEP=1
run ready-after-three-early-polls 0
is polls-until-ready "$(grep -cE '^curl .* follow=0 data= [^ ]+/api/me$' "$T/calls")" 5
torn_down torn-down-after-a-wait pi-smoke-prod-s1

# ---- not a working install: each of these alone ends in exit 1, logs, teardown ----------------------
# expect_refused NAME FRAGMENT -> run with a zero budget, exit 1, the TIMEOUT line names FRAGMENT
expect_refused() {
  KEEP=1
  run "$1" 1 INSTALL_SMOKE_BUDGET=0
  refused "$1" "$2"
  called    "$1-prints-logs" "^docker compose .*-p pi-smoke-prod-s1 .*logs"
  torn_down "$1-torn-down" pi-smoke-prod-s1
  work_removed "$1-work-directory-removed"
}
# /api/me answers without a session: the sign-in is not enforced
reset_fixture; fx me-anon-code 200
expect_refused open-without-a-session "/api/me"
# the OIDC entry point redirects somewhere else than the realm
reset_fixture; fx redirect-path "/login?error"
expect_refused redirect-not-to-the-realm "/oauth2/authorization/oidc"
reset_fixture; fx redirect-path "/auth/realms/other/protocol/openid-connect/auth"
expect_refused redirect-to-another-realm "/oauth2/authorization/oidc"
# Keycloak shows an error page instead of the form
reset_fixture; fx login.html "<html><body>We are sorry... Invalid parameter: redirect_uri</body></html>"
expect_refused no-sign-in-form "form"
# the form refuses the user: no session afterwards
reset_fixture; touch "$T/form-refuses"
expect_refused form-sign-in-refused "/api/me"
# signed in, but the triage page is refused or is not the API
reset_fixture; fx triage-code 403
expect_refused triage-forbidden "/api/triage"
reset_fixture; fx triage.json "<html>the SPA shell</html>"
expect_refused triage-not-json "/api/triage"
# the runtime role may delete audit rows
reset_fixture; fx psql-delete "DELETE 0"
expect_refused audit-delete-allowed "audit_entry"
# only the trigger refuses (P0001): the grant layer is open
reset_fixture; fx psql-delete "ERROR:  P0001"
expect_refused audit-delete-refused-by-the-trigger-only "audit_entry"
# the grants step did not run: the operational tables are not writable
reset_fixture; fx psql-grant f
expect_refused grants-step-not-applied "grants"

# an empty triage page IS a working install here: this stack has no engine (the good runs above
# answer {"engines":[],"errorGroups":[]}); a page with content is one too
reset_fixture; fx triage.json '{"engines":[{"id":"e","reachable":true}],"errorGroups":[{"total":1}]}'; KEEP=1
run triage-with-content 0

# ---- `up` or the user creation fails: exit 1, logs, still torn down ---------------------------------
reset_fixture; touch "$T/up-fails"; KEEP=1
run up-fails 1
not_called no-poll-after-failed-up "^curl "
called    logs-printed-after-failed-up "^docker compose .* logs"
torn_down torn-down-after-failed-up pi-smoke-prod-s1
work_removed work-directory-removed-after-failed-up
reset_fixture; touch "$T/kcadm-fails"; KEEP=1
run kcadm-fails 1
not_called no-poll-after-failed-kcadm "^curl "
torn_down torn-down-after-failed-kcadm pi-smoke-prod-s1

# ---- the form parser: the action of the sign-in form, entities decoded ------------------------------
# shellcheck source=scripts/lib/install-smoke-lib.sh
. "$LIB"
printf '%s' "$LOGIN_PAGE" | sed 's|@ORIGIN@|https://h:1|g' >"$T/page.html"
is form-action-picks-the-login-form-and-decodes-entities "$(smoke_form_action "$T/page.html" 2>/dev/null)" \
  "https://h:1/auth/realms/inspector/login-actions/authenticate?session_code=abc&execution=e1&tab_id=t1"
echo '<html><p>no form here</p></html>' >"$T/page.html"
if smoke_form_action "$T/page.html" >/dev/null 2>&1; then bad "form-action-fails-without-a-form: rc 0"; else ok form-action-fails-without-a-form; fi

# ---- the publish workflows run the mode against the images they just pushed -------------------------
# step_with FILE FIXED-STRING -> the workflow step (from its `- name:` line) that holds the string
step_with() {
  awk -v want="$2" '
    /^      - (name|uses|id|run):/ { if (hit) { printf "%s", block; exit } block = "" }
    { block = block $0 "\n"; if (index($0, want)) hit = 1 }
    END { if (hit) printf "%s", block }' "$1"
}
line_of() { grep -nF -- "$2" "$1" | head -1 | cut -d: -f1; }
# before NAME FILE EARLIER LATER
before() {
  local a b; a="$(line_of "$2" "$3")"; b="$(line_of "$2" "$4")"
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"
  else bad "$1: ${2#"$ROOT"/} has '$3' at line ${a:-none} and '$4' at line ${b:-none}"; fi
}
EDGE="$ROOT/.github/workflows/publish-edge.yml"
REL="$ROOT/.github/workflows/release.yml"
RUN_LINE='run: bash scripts/install-smoke.sh prod'
# shellcheck disable=SC2016
{
before edge-prod-smoke-after-the-seed-push    "$EDGE" 'id: build-seed' "$RUN_LINE"
before release-prod-smoke-after-the-seed-push "$REL"  'id: build-seed' "$RUN_LINE"
# a red smoke stops the release: the step comes before the GitHub Release is created
before release-prod-smoke-before-the-release  "$REL"  "$RUN_LINE" 'name: GitHub Release'
if grep -qF 'PI_VERSION: sha-${{ steps.src.outputs.short }}' <<<"$(step_with "$EDGE" "$RUN_LINE")"; then ok edge-prod-smoke-uses-the-sha-tag
else bad "edge-prod-smoke-uses-the-sha-tag: the step's env has no PI_VERSION: sha-\${{ steps.src.outputs.short }}"; fi
if grep -qF 'PI_VERSION: ${{ env.IMAGE_VERSION }}' <<<"$(step_with "$REL" "$RUN_LINE")"; then ok release-prod-smoke-uses-the-image-tag
else bad "release-prod-smoke-uses-the-image-tag: the step's env has no PI_VERSION: \${{ env.IMAGE_VERSION }}"; fi
}
