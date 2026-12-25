# shellcheck shell=bash
# Readiness polling for scripts/install-smoke.sh (#886, #920). Sourced, not run.
# Selftests: scripts/install-smoke-selftest.sh, scripts/install-smoke-prod-selftest.sh.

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

# ---- mode `prod` (#920) ----------------------------------------------------------------------------

# smoke_secret -> 32 random hex characters
smoke_secret() { openssl rand -hex 16; }

# smoke_tls DIR HOST -> a throwaway CA (ca.crt) and a server certificate for HOST signed by it
# (server.crt, server.key) in DIR. The CA key is deleted: nothing else is ever signed with it.
smoke_tls() {
  local dir="$1" host="$2"
  mkdir -p "$dir" || return 1
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=pi-install-smoke-ca" \
    -keyout "$dir/ca.key" -out "$dir/ca.crt" >/dev/null 2>&1 || return 1
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$host" \
    -keyout "$dir/server.key" -out "$dir/server.csr" >/dev/null 2>&1 || return 1
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$host" >"$dir/server.ext"
  openssl x509 -req -in "$dir/server.csr" -CA "$dir/ca.crt" -CAkey "$dir/ca.key" -CAcreateserial \
    -days 2 -extfile "$dir/server.ext" -out "$dir/server.crt" >/dev/null 2>&1 || return 1
  rm -f "$dir/ca.key" "$dir/ca.srl" "$dir/server.csr" "$dir/server.ext"
  # the proxy runs as root, the backend does not: it must be able to read the CA certificate
  chmod 644 "$dir/ca.crt" "$dir/server.crt"
}

# smoke_form_action FILE -> the action URL of the sign-in form in a Keycloak login page
smoke_form_action() {
  python3 - "$1" <<'PY'
import html, re, sys
try:
    page = open(sys.argv[1], encoding="utf-8", errors="replace").read()
except OSError:
    sys.exit(1)
forms = re.findall(r"<form\b[^>]*>", page, re.I)
forms.sort(key=lambda f: "kc-form-login" not in f)
for form in forms:
    m = re.search(r'\baction="([^"]+)"', form)
    if m:
        print(html.unescape(m.group(1)))
        sys.exit(0)
sys.exit(1)
PY
}

# smoke_prod_ready BASE_URL CA_FILE USER PASSWORD WORKDIR -> rc 0 when the OIDC install works for
# a browser: no session is a 401, the sign-in redirect points at the realm, the Keycloak form
# signs USER in, and /api/me and /api/triage then answer 200. BASE_URL is https://<name>:<port>;
# the name resolves to this host for curl only. The last state is left in SMOKE_STATE.
smoke_prod_ready() {
  local base="$1" ca="$2" user="$3" password="$4" work="$5" hostport code location action
  local jar="$5/cookies.txt"
  hostport="${base#https://}"
  local c=(curl -s --cacert "$ca" --resolve "$hostport:127.0.0.1" --max-time 30)
  rm -f "$jar" "$work/login.html" "$work/triage.json"

  code="$("${c[@]}" -o /dev/null -w '%{http_code}' "$base/api/me" 2>/dev/null)"
  if [ "$code" != 401 ]; then SMOKE_STATE="/api/me without a session answered ${code:-nothing}, want 401"; return 1; fi

  location="$("${c[@]}" -o /dev/null -w '%{redirect_url}' "$base/oauth2/authorization/oidc" 2>/dev/null)"
  case "$location" in
    "$base/auth/realms/inspector/"*) ;;
    *) SMOKE_STATE="/oauth2/authorization/oidc redirects to '${location:-nothing}', want $base/auth/realms/inspector/..."; return 1 ;;
  esac

  # the browser's way: follow the redirect to the form, post it, follow the redirects back
  "${c[@]}" -L -b "$jar" -c "$jar" -o "$work/login.html" "$base/oauth2/authorization/oidc" 2>/dev/null || true
  action="$(smoke_form_action "$work/login.html")"
  if [ -z "$action" ]; then SMOKE_STATE="the Keycloak sign-in page has no form"; return 1; fi
  "${c[@]}" -L -b "$jar" -c "$jar" -o /dev/null \
    --data-urlencode "username=$user" --data-urlencode "password=$password" "$action" 2>/dev/null || true

  code="$("${c[@]}" -b "$jar" -o /dev/null -w '%{http_code}' "$base/api/me" 2>/dev/null)"
  if [ "$code" != 200 ]; then SMOKE_STATE="/api/me after the form sign-in answered ${code:-nothing}, want 200"; return 1; fi

  code="$("${c[@]}" -b "$jar" -o "$work/triage.json" -w '%{http_code}' "$base/api/triage" 2>/dev/null)"
  if [ "$code" != 200 ]; then SMOKE_STATE="/api/triage answered ${code:-nothing}, want 200"; return 1; fi
  if ! python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); d["engines"]; d["errorGroups"]' "$work/triage.json" 2>/dev/null; then
    SMOKE_STATE="/api/triage answered 200 but not a triage document"; return 1
  fi
  # shellcheck disable=SC2034  # read by the caller
  SMOKE_STATE="signed in as $user through Keycloak, /api/triage answers"
}
