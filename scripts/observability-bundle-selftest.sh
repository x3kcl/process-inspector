#!/usr/bin/env bash
# Selftest for the observability pack (#943): scripts/observability-bundle.sh packs the alert
# rules, the Grafana dashboards with their provisioning files and a sample scrape config
# (deploy/prometheus/, deploy/grafana/) into one tar.gz, and release.yml attaches it to the
# GitHub Release as process-inspector-observability.tar.gz, so a user who installs from release
# assets gets the alert rules without a clone.
#
# The bundle is built in a throwaway git repository that holds a copy of this tree's files plus a
# planted committed dashboard (whole directories are packed, so a later rule or dashboard ships
# without a change to the script) and a planted uncommitted file, so the real checkout is never
# written to. Fixture cases first, the real workflow last.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REL="$ROOT/.github/workflows/release.yml"
ASSET=process-inspector-observability.tar.gz
TOP=process-inspector-observability
SCRIPT=scripts/observability-bundle.sh
SAMPLE=deploy/prometheus/prometheus.sample.yml

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# --- 1. the bundle -----------------------------------------------------------------------------------
# A repository like this one: the files git knows or would add (ignored files stay out), committed.
REPO="$TMP/repo"
mkdir "$REPO"
(cd "$ROOT" && git ls-files -co --exclude-standard -z -- deploy/prometheus deploy/grafana "$SCRIPT" README.md \
  | xargs -0 -r cp --parents -t "$REPO")
# a dashboard a later change adds: committed, so it must ship
echo '{"title":"planted later dashboard"}' >"$REPO/deploy/grafana/dashboards/planted-later.json"
git -C "$REPO" init -q
git -C "$REPO" -c user.name=selftest -c user.email=selftest@example.invalid add -A
git -C "$REPO" -c user.name=selftest -c user.email=selftest@example.invalid commit -q -m fixture
# what a working directory holds on top: a file nobody committed
echo "planted-untracked" >"$REPO/deploy/prometheus/scrape-password"
echo '{"title":"planted draft"}' >"$REPO/deploy/grafana/dashboards/draft.json"

OUT="$TMP/out/$ASSET"
mkdir "$TMP/out"
if [ ! -f "$REPO/$SCRIPT" ]; then
  bad "bundle-script-exists: $SCRIPT is missing"
else
  ok "bundle-script-exists"
  (cd "$TMP" && bash "$REPO/$SCRIPT" "$OUT") >"$TMP/bundle.log" 2>&1
  rc=$?
  if [ "$rc" = 0 ]; then ok "bundle-script-exits-0"; else bad "bundle-script-exits-0: exit $rc: $(tail -3 "$TMP/bundle.log" | tr '\n' ' ')"; fi
  (cd "$TMP" && bash "$REPO/$SCRIPT") >/dev/null 2>&1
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
for f in deploy/prometheus/alert-rules.yml "$SAMPLE" \
         deploy/grafana/dashboards/bff.json deploy/grafana/dashboards/fleet.json deploy/grafana/dashboards/operations.json \
         deploy/grafana/provisioning/dashboards/dashboards.yml deploy/grafana/provisioning/datasources/prometheus.yml; do
  grep -qxF "$TOP/$f" "$LIST" || missing="$missing $f"
done
if [ -z "$missing" ]; then ok "bundle-holds-rules-dashboards-provisioning-and-sample"
else bad "bundle-holds-rules-dashboards-provisioning-and-sample: missing$missing"; fi

if grep -qxF "$TOP/deploy/grafana/dashboards/planted-later.json" "$LIST"; then ok "bundle-packs-whole-directories"
else bad "bundle-packs-whole-directories: a dashboard committed later is not in the bundle"; fi

# everything git tracks under the two directories except the two repository-only files, nothing else
want="$(git -C "$REPO" ls-files -- deploy/prometheus deploy/grafana \
  | grep -vxF -e deploy/prometheus/alert-rules.test.yml -e deploy/prometheus/prometheus.demo.yml | sed "s|^|$TOP/|" | sort)"
if [ -s "$LIST" ] && [ "$(cat "$LIST")" = "$want" ]; then ok "bundle-is-exactly-the-two-tracked-directories"
else bad "bundle-is-exactly-the-two-tracked-directories: differs: $(comm -3 "$LIST" <(echo "$want") | tr -s '\t\n' ' ')"; fi

repo_only="$(grep -E '/(alert-rules\.test\.yml|prometheus\.demo\.yml)$' "$LIST" | tr '\n' ' ')"
if [ -s "$LIST" ] && [ -z "$repo_only" ]; then ok "bundle-leaves-out-the-rule-test-and-the-demo-scrape"
else bad "bundle-leaves-out-the-rule-test-and-the-demo-scrape: ${repo_only:-the bundle is empty}"; fi

planted="$(grep -E '/(scrape-password|draft\.json)$' "$LIST" | tr '\n' ' ')"
if [ -s "$LIST" ] && [ -z "$planted" ]; then ok "bundle-holds-no-uncommitted-file"
else bad "bundle-holds-no-uncommitted-file: ${planted:-the bundle is empty}"; fi

EXTRACT="$TMP/extract"
mkdir "$EXTRACT"
[ -s "$OUT" ] && tar -xzf "$OUT" -C "$EXTRACT" 2>/dev/null
if [ -f "$EXTRACT/$TOP/deploy/prometheus/alert-rules.yml" ] \
  && cmp -s "$EXTRACT/$TOP/deploy/prometheus/alert-rules.yml" "$REPO/deploy/prometheus/alert-rules.yml" \
  && cmp -s "$EXTRACT/$TOP/deploy/grafana/dashboards/fleet.json" "$REPO/deploy/grafana/dashboards/fleet.json"; then ok "bundle-files-are-byte-identical"
else bad "bundle-files-are-byte-identical: alert-rules.yml or fleet.json differs from the repository"; fi

# --- 2. the sample scrape config ---------------------------------------------------------------------
# sample_problems FILE -> one line per fault, nothing when clean. Comments do not count.
sample_problems() {
  local body
  [ -f "$1" ] || { echo "the sample scrape config is missing"; return; }
  body="$(sed 's/[[:space:]]*#.*$//' "$1")"
  grep -qE '^[[:space:]]*metrics_path:[[:space:]]*/actuator/prometheus[[:space:]]*$' <<<"$body" || echo "metrics_path is not /actuator/prometheus"
  grep -qE '^[[:space:]]*password:' <<<"$body" && echo "a literal password"
  grep -qE '^[[:space:]]*password_file:[[:space:]]*[^[:space:]]' <<<"$body" || echo "no password_file"
  grep -qE '^[[:space:]]*-[[:space:]]*"?alert-rules\.yml"?[[:space:]]*$' <<<"$body" || echo "rule_files does not load alert-rules.yml"
  grep -qE 'backend:8080|localhost|127\.0\.0\.1' <<<"$body" && echo "the target is a demo address, not a placeholder"
  grep -qF 'METRICS' "$1" || echo "the METRICS grant is not mentioned"
}

# sample_case NAME WANTED_FRAGMENT FILE ('' = clean)
sample_case() {
  local got; got="$(sample_problems "$3")"
  if [ -z "$2" ]; then
    if [ -z "$got" ]; then ok "$1"; else bad "$1: $(tr '\n' ';' <<<"$got")"; fi
  elif grep -qF "$2" <<<"$got"; then ok "$1"
  else bad "$1: wanted '$2', got '${got:-nothing}'"; fi
}

cat >"$TMP/sample-good.yml" <<'YML'
# The scrape account needs the METRICS grant.
rule_files:
  - alert-rules.yml
scrape_configs:
  - job_name: process-inspector
    metrics_path: /actuator/prometheus
    basic_auth:
      username: metrics
      password_file: /etc/prometheus/scrape-password
    static_configs:
      - targets: ["inspector.example.com:443"]
YML
sed 's|password_file: .*|password: dev|' "$TMP/sample-good.yml" >"$TMP/sample-literal.yml"
sed 's|/actuator/prometheus|/metrics|' "$TMP/sample-good.yml" >"$TMP/sample-path.yml"
sed 's|inspector.example.com:443|backend:8080|' "$TMP/sample-good.yml" >"$TMP/sample-demo-target.yml"
sed '1d' "$TMP/sample-good.yml" >"$TMP/sample-no-grant.yml"
sed 's|  - alert-rules.yml|  - /etc/prometheus/other.yml|' "$TMP/sample-good.yml" >"$TMP/sample-no-rules.yml"
sed 's|      password_file: .*|      # password_file: /etc/prometheus/scrape-password|' "$TMP/sample-good.yml" >"$TMP/sample-commented.yml"

sample_case "fixture-sample-clean"                 ""                                   "$TMP/sample-good.yml"
sample_case "fixture-sample-literal-password"      "a literal password"                 "$TMP/sample-literal.yml"
sample_case "fixture-sample-other-metrics-path"    "metrics_path is not"                "$TMP/sample-path.yml"
sample_case "fixture-sample-demo-target"           "demo address"                       "$TMP/sample-demo-target.yml"
sample_case "fixture-sample-grant-not-mentioned"   "METRICS grant is not mentioned"     "$TMP/sample-no-grant.yml"
sample_case "fixture-sample-rules-not-loaded"      "does not load alert-rules.yml"      "$TMP/sample-no-rules.yml"
sample_case "fixture-sample-password-file-commented-out" "no password_file"             "$TMP/sample-commented.yml"
sample_case "fixture-sample-missing"               "is missing"                         "$TMP/no-such-file.yml"
sample_case "bundled-sample-scrape-config"         ""                                   "$EXTRACT/$TOP/$SAMPLE"

# --- 3. release.yml attaches the bundle --------------------------------------------------------------
# workflow_problems FILE -> one line per fault, nothing when clean
workflow_problems() {
  local wf="$1" build release step files
  build="$(grep -nE '^[[:space:]]+(run:|bash|[a-z./]*)[^#]*scripts/observability-bundle\.sh' "$wf" | head -1 | cut -d: -f1)"
  release="$(grep -nE '^[[:space:]]+- name: GitHub Release' "$wf" | head -1 | cut -d: -f1)"
  [ -n "$release" ] || { echo "no 'GitHub Release' step"; return; }
  if [ -z "$build" ]; then echo "no step runs scripts/observability-bundle.sh"
  elif [ "$build" -gt "$release" ]; then echo "scripts/observability-bundle.sh runs after the 'GitHub Release' step"; fi
  grep -qE "scripts/observability-bundle\.sh[^#]*/$ASSET" "$wf" || echo "the bundle is not written as $ASSET"
  # the release step: from its name line to the next step or the end of the file
  step="$(awk -v s="$release" 'NR > s && /^[[:space:]]+- name:/ { exit } NR >= s' "$wf" | grep -v '^[[:space:]]*#')"
  files="$(awk '/^[[:space:]]+files:/ { on = 1; print; next } on && /^[[:space:]]+[a-z_]+:/ { on = 0 } on' <<<"$step")"
  grep -qF "/$ASSET" <<<"$files" || echo "'files:' of the release step does not list $ASSET"
  grep -qF "docker/docker-compose.release.yml" <<<"$files" || echo "'files:' of the release step lost docker-compose.release.yml"
  grep -qF "/process-inspector-prod.tar.gz" <<<"$files" || echo "'files:' of the release step lost process-inspector-prod.tar.gz"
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
      - name: Build the observability pack
        run: bash scripts/observability-bundle.sh "$RUNNER_TEMP/process-inspector-observability.tar.gz"
      - name: GitHub Release (quick-start compose attached)
        uses: softprops/action-gh-release@0000000000000000000000000000000000000000 # v0
        with:
          files: |
            docker/docker-compose.release.yml
            ${{ runner.temp }}/process-inspector-prod.tar.gz
            ${{ runner.temp }}/process-inspector-observability.tar.gz
          body_path: ${{ runner.temp }}/release-body.md
YML
sed '/process-inspector-observability.tar.gz$/d' "$TMP/wf-good.yml" >"$TMP/wf-not-attached.yml"
sed '/process-inspector-prod.tar.gz$/d' "$TMP/wf-good.yml" >"$TMP/wf-lost-prod.yml"
sed '/docker-compose.release.yml$/d' "$TMP/wf-good.yml" >"$TMP/wf-lost-compose.yml"
sed 's|/process-inspector-observability.tar.gz"$|/observability.tgz"|' "$TMP/wf-good.yml" >"$TMP/wf-other-name.yml"
{ sed -n '1p;4,$p' "$TMP/wf-good.yml"; sed -n '2,3p' "$TMP/wf-good.yml"; } >"$TMP/wf-late.yml"
sed 's|^        run: bash scripts/observability-bundle.sh|        # run: bash scripts/observability-bundle.sh|' "$TMP/wf-good.yml" >"$TMP/wf-commented.yml"

wf_case "fixture-workflow-clean"                       ""                                   "$TMP/wf-good.yml"
wf_case "fixture-workflow-bundle-not-attached"         "does not list $ASSET"               "$TMP/wf-not-attached.yml"
wf_case "fixture-workflow-prod-bundle-dropped"         "lost process-inspector-prod.tar.gz" "$TMP/wf-lost-prod.yml"
wf_case "fixture-workflow-compose-file-dropped"        "lost docker-compose.release.yml"    "$TMP/wf-lost-compose.yml"
wf_case "fixture-workflow-other-asset-name"            "not written as $ASSET"              "$TMP/wf-other-name.yml"
wf_case "fixture-workflow-bundle-built-after-release"  "runs after the 'GitHub Release' step" "$TMP/wf-late.yml"
wf_case "fixture-workflow-build-step-commented-out"    "no step runs scripts/observability-bundle.sh" "$TMP/wf-commented.yml"
wf_case "release-workflow-builds-and-attaches-the-bundle" ""                                "$REL"
