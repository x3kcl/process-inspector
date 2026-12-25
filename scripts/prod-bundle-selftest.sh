#!/usr/bin/env bash
# Selftest for the production bundle (#919, #893): scripts/prod-bundle.sh packs what a user needs
# for docs/INSTALL.md without a clone (docker/docker-compose.prod.yml, docker/prod/ and
# deploy/sql/audit-roles.sql) into one tar.gz, and release.yml attaches it to the GitHub Release
# as process-inspector-prod.tar.gz.
#
# The bundle is built in a throwaway git repository that holds a copy of this tree's files plus
# planted per-install files (an env file, a key), so the real checkout is never written to.
# Fixture cases first, the real workflow and the real docs last.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REL="$ROOT/.github/workflows/release.yml"
INSTALL="$ROOT/docs/INSTALL.md"
ASSET=process-inspector-prod.tar.gz
TOP=process-inspector-prod

HAVE_DOCKER=1
if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  HAVE_DOCKER=0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# --- 1. the bundle -----------------------------------------------------------------------------------
# A repository like this one: the files git knows or would add (ignored files stay out), committed.
REPO="$TMP/repo"
mkdir "$REPO"
(cd "$ROOT" && git ls-files -co --exclude-standard -z -- \
    docker/docker-compose.prod.yml docker/prod deploy/sql scripts/prod-bundle.sh README.md \
  | xargs -0 -r cp --parents -t "$REPO")
git -C "$REPO" init -q
git -C "$REPO" -c user.name=selftest -c user.email=selftest@example.invalid add -A
git -C "$REPO" -c user.name=selftest -c user.email=selftest@example.invalid commit -q -m fixture
# what an operator's working directory holds on top: secrets and a key, all git-ignored
mkdir -p "$REPO/docker/prod/tls"
echo "POSTGRES_PASSWORD=planted-secret" >"$REPO/docker/prod/.env"
echo "INSPECTOR_SECRET=planted-secret"  >"$REPO/docker/prod/backend.env"
echo "planted-key"                      >"$REPO/docker/prod/tls/privkey.pem"
# and a file nobody added yet
echo "planted-untracked" >"$REPO/docker/prod/notes.txt"

OUT="$TMP/out/$ASSET"
mkdir "$TMP/out"
if [ ! -f "$REPO/scripts/prod-bundle.sh" ]; then
  bad "bundle-script-exists: scripts/prod-bundle.sh is missing"
else
  ok "bundle-script-exists"
  if (cd "$TMP" && bash "$REPO/scripts/prod-bundle.sh" "$OUT") >"$TMP/bundle.log" 2>&1; then ok "bundle-script-exits-0"
  else bad "bundle-script-exits-0: $(tail -3 "$TMP/bundle.log" | tr '\n' ' ')"; fi
  (cd "$TMP" && bash "$REPO/scripts/prod-bundle.sh") >/dev/null 2>&1
  rc=$?
  if [ "$rc" = 2 ]; then ok "bundle-script-without-a-target-is-usage-2"; else bad "bundle-script-without-a-target-is-usage-2: exit $rc"; fi
fi

LIST="$TMP/list"
: >"$LIST"
if [ -s "$OUT" ] && tar -tzf "$OUT" >"$TMP/list.raw" 2>/dev/null; then
  ok "bundle-is-a-gzip-tar"
  grep -v '/$' "$TMP/list.raw" | sort >"$LIST"
else
  bad "bundle-is-a-gzip-tar: no readable tar.gz at the target path"
fi

outside="$(grep -cv "^$TOP/" "$LIST")"
if [ -s "$LIST" ] && [ "$outside" = 0 ]; then ok "bundle-has-one-top-folder"
else bad "bundle-has-one-top-folder: $outside of $(grep -c . "$LIST") entries are outside $TOP/"; fi

missing=""
for f in docker/docker-compose.prod.yml docker/prod/Caddyfile docker/prod/env.example docker/prod/db-roles.sh \
         docker/prod/backend-entrypoint.sh docker/prod/scope-mapping.yml docker/prod/keycloak-realm.json \
         deploy/sql/audit-roles.sql; do
  grep -qxF "$TOP/$f" "$LIST" || missing="$missing $f"
done
if [ -z "$missing" ]; then ok "bundle-holds-the-install-files"; else bad "bundle-holds-the-install-files: missing$missing"; fi

# everything git tracks under the three paths, and nothing else (no README, no scripts/)
want="$(git -C "$REPO" ls-files -- docker/docker-compose.prod.yml docker/prod deploy/sql/audit-roles.sql | sed "s|^|$TOP/|" | sort)"
if [ -s "$LIST" ] && [ "$(cat "$LIST")" = "$want" ]; then ok "bundle-is-exactly-the-three-tracked-paths"
else bad "bundle-is-exactly-the-three-tracked-paths: differs: $(comm -3 "$LIST" <(echo "$want") | tr -s '\t\n' ' ')"; fi

planted="$(grep -E '/(\.env|backend\.env|notes\.txt)$|/tls/|\.pem$|\.key$' "$LIST" | tr '\n' ' ')"
if [ -s "$LIST" ] && [ -z "$planted" ]; then ok "bundle-holds-no-per-install-file"
else bad "bundle-holds-no-per-install-file: ${planted:-the bundle is empty}"; fi

# the scripts the containers run keep their content
EXTRACT="$TMP/extract"
mkdir "$EXTRACT"
[ -s "$OUT" ] && tar -xzf "$OUT" -C "$EXTRACT" 2>/dev/null
if [ -f "$EXTRACT/$TOP/deploy/sql/audit-roles.sql" ] \
  && cmp -s "$EXTRACT/$TOP/deploy/sql/audit-roles.sql" "$REPO/deploy/sql/audit-roles.sql" \
  && cmp -s "$EXTRACT/$TOP/docker/prod/db-roles.sh" "$REPO/docker/prod/db-roles.sh"; then ok "bundle-files-are-byte-identical"
else bad "bundle-files-are-byte-identical: audit-roles.sql or db-roles.sh differs from the repository"; fi

# --- 2. the extracted tree is enough for `docker compose` -------------------------------------------
if [ "$HAVE_DOCKER" = 0 ]; then
  echo "SKIP compose cases: docker compose is not installed (CI runs them)"
else
  B="$EXTRACT/$TOP"
  mkdir -p "$B/docker/prod"
  cat >"$TMP/fixture.env" <<'ENV'
PI_VERSION=9.9.9
PI_HOSTNAME=inspector.example.test
POSTGRES_PASSWORD=fixture-owner-password
INSPECTOR_APP_PASSWORD=fixture-app-password
INSPECTOR_OIDC_ISSUER_URI=https://idp.example.test/realms/inspector
INSPECTOR_OIDC_CLIENT_ID=fixture-client
INSPECTOR_OIDC_CLIENT_SECRET=fixture-client-secret
INSPECTOR_ACCESS_ADMIN_GROUP=fixture-access-admins
ENV
  # the commands of docs/INSTALL.md, run from the extracted folder with a clean environment
  if [ -f "$B/docker/prod/env.example" ] && cp "$TMP/fixture.env" "$B/docker/prod/.env" \
    && (cd "$B" && env -i PATH="$PATH" HOME="${HOME:-/tmp}" docker compose -f docker/docker-compose.prod.yml \
          --env-file docker/prod/.env --profile keycloak config --format json) >"$TMP/config.json" 2>"$TMP/config.err"; then
    ok "extracted-bundle-renders"
    # every bind mount of a file the stack ships must be in the bundle. Not checked: the TLS
    # directory (the operator fills it) and sources outside the folder (/dev/null).
    gone=""
    while IFS= read -r src; do
      case "$src" in
        "$B/docker/prod/tls") continue ;;
        "$B"/*) [ -e "$src" ] || gone="$gone ${src#"$B"/}" ;;
      esac
    done < <(jq -r '.services[].volumes[]? | select(.type == "bind") | .source' "$TMP/config.json" | sort -u)
    binds="$(jq -r '[.services[].volumes[]? | select(.type == "bind") | .source] | unique | length' "$TMP/config.json")"
    if [ -z "$gone" ] && [ "$binds" -ge 6 ]; then ok "every-shipped-bind-source-is-in-the-bundle"
    else bad "every-shipped-bind-source-is-in-the-bundle: $binds bind sources, not in the bundle:$gone"; fi
  else
    bad "extracted-bundle-renders: $(head -3 "$TMP/config.err" 2>/dev/null | tr '\n' ' ')"
  fi
fi

# --- 3. release.yml attaches the bundle --------------------------------------------------------------
# workflow_problems FILE -> one line per fault, nothing when clean
workflow_problems() {
  local wf="$1" build release step
  build="$(grep -nE '^[[:space:]]+(run:|bash|[a-z./]*)[^#]*scripts/prod-bundle\.sh' "$wf" | head -1 | cut -d: -f1)"
  release="$(grep -nE '^[[:space:]]+- name: GitHub Release' "$wf" | head -1 | cut -d: -f1)"
  [ -n "$release" ] || { echo "no 'GitHub Release' step"; return; }
  if [ -z "$build" ]; then echo "no step runs scripts/prod-bundle.sh"
  elif [ "$build" -gt "$release" ]; then echo "scripts/prod-bundle.sh runs after the 'GitHub Release' step"; fi
  grep -qE "scripts/prod-bundle\.sh[^#]*/$ASSET" "$wf" || echo "the bundle is not written as $ASSET"
  # the release step: from its name line to the next step or the end of the file
  step="$(awk -v s="$release" 'NR > s && /^[[:space:]]+- name:/ { exit } NR >= s' "$wf" | grep -v '^[[:space:]]*#')"
  files="$(awk '/^[[:space:]]+files:/ { on = 1; print; next } on && /^[[:space:]]+[a-z_]+:/ { on = 0 } on' <<<"$step")"
  grep -qF "/$ASSET" <<<"$files" || echo "'files:' of the release step does not list $ASSET"
  grep -qF "docker/docker-compose.release.yml" <<<"$files" || echo "'files:' of the release step lost docker-compose.release.yml"
}

# wf_case NAME WANTED_FRAGMENT FILE ('' = clean)
wf_case() {
  local got; got="$(workflow_problems "$3")"
  if [ -z "$2" ]; then
    if [ -z "$got" ]; then ok "$1"; else bad "$1: $(tr '\n' ';' <<<"$got")"; fi
  elif grep -qF "$2" <<<"$got"; then ok "$1"
  else bad "$1: wanted '$2', got '${got:-nothing}'"; fi
}

cat >"$TMP/wf-good.yml" <<'YML'
    steps:
      - name: Build the production bundle
        run: bash scripts/prod-bundle.sh "$RUNNER_TEMP/process-inspector-prod.tar.gz"
      - name: GitHub Release (quick-start compose attached)
        uses: softprops/action-gh-release@0000000000000000000000000000000000000000 # v0
        with:
          files: |
            docker/docker-compose.release.yml
            ${{ runner.temp }}/process-inspector-prod.tar.gz
          body_path: ${{ runner.temp }}/release-body.md
YML
sed '/process-inspector-prod.tar.gz$/d' "$TMP/wf-good.yml" >"$TMP/wf-not-attached.yml"
sed '/docker-compose.release.yml$/d' "$TMP/wf-good.yml" >"$TMP/wf-lost-compose.yml"
sed 's|/process-inspector-prod.tar.gz"$|/prod.tgz"|' "$TMP/wf-good.yml" >"$TMP/wf-other-name.yml"
{ sed -n '1p;4,$p' "$TMP/wf-good.yml"; sed -n '2,3p' "$TMP/wf-good.yml"; } >"$TMP/wf-late.yml"
sed 's|^        run: bash scripts/prod-bundle.sh|        # run: bash scripts/prod-bundle.sh|' "$TMP/wf-good.yml" >"$TMP/wf-commented.yml"

wf_case "fixture-workflow-clean"                       ""                                   "$TMP/wf-good.yml"
wf_case "fixture-workflow-bundle-not-attached"         "does not list $ASSET"               "$TMP/wf-not-attached.yml"
wf_case "fixture-workflow-compose-file-dropped"        "lost docker-compose.release.yml"    "$TMP/wf-lost-compose.yml"
wf_case "fixture-workflow-other-asset-name"            "not written as $ASSET"              "$TMP/wf-other-name.yml"
wf_case "fixture-workflow-bundle-built-after-release"  "runs after the 'GitHub Release' step" "$TMP/wf-late.yml"
wf_case "fixture-workflow-build-step-commented-out"    "no step runs scripts/prod-bundle.sh" "$TMP/wf-commented.yml"
wf_case "release-workflow-builds-and-attaches-the-bundle" ""                                "$REL"

# --- 4. docs/INSTALL.md section 2 names the asset, download first ------------------------------------
section="$(awk '/^## 2\./ { on = 1; next } /^## / { on = 0 } on' "$INSTALL")"
if grep -qF "$ASSET" <<<"$section"; then ok "install-doc-names-the-asset"
else bad "install-doc-names-the-asset: section 2 of docs/INSTALL.md does not mention $ASSET"; fi
untar="$(grep -nE 'tar .*-?x.*'"$ASSET"'|tar -?[a-z]*x' <<<"$section" | head -1 | cut -d: -f1)"
clone="$(grep -n 'git clone' <<<"$section" | head -1 | cut -d: -f1)"
if [ -n "$untar" ] && { [ -z "$clone" ] || [ "$untar" -lt "$clone" ]; }; then ok "install-doc-untars-before-it-clones"
else bad "install-doc-untars-before-it-clones: tar line '${untar:-none}', git clone line '${clone:-none}'"; fi
if grep -qE "cd $TOP\$" <<<"$section"; then ok "install-doc-enters-the-bundle-folder"
else bad "install-doc-enters-the-bundle-folder: no 'cd $TOP' line in section 2"; fi
