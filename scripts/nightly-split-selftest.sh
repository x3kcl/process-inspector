#!/usr/bin/env bash
#
# nightly-split-selftest.sh — pins #847: the supply-chain scan is its own scheduled workflow, so an
# upstream CVE no longer reddens the test nightly, and the watchdog comments on the open
# "Nightly is red" issue when the set of failing jobs changes (once per changed set, never per night).
# Helper cases first (scripts/nightly-failed-set.sh), the real tree last. Text checks only: nothing is
# dispatched. ci-light lint runs it.
#
# Helper contract: nightly-failed-set.sh <current-jobs-csv>, issue text on stdin.
#   exit 0  the set changed, or the text carries no `<!-- nightly-failed-jobs: a,b -->` marker (comment)
#   exit 1  the newest marker names the same set (stay quiet)
#   exit 2  usage error
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2
pass=0 fail=0
ok() { pass=$((pass + 1)); }
no() { echo "FAIL $*" >&2; fail=$((fail + 1)); }
HELPER=scripts/nightly-failed-set.sh

# set_case NAME WANT_EXIT CURRENT_CSV ISSUE_TEXT
set_case() {
  local got=0
  printf '%s\n' "$4" | bash "$HELPER" "$3" > /dev/null 2>&1 || got=$?
  if [ "$got" = "$2" ]; then ok; else no "$1: exit $got, want $2"; fi
}
M='<!-- nightly-failed-jobs: a,b -->'
set_case same-set           1 "a,b" "Nightly #7 concluded failure.
$M"
set_case changed-job        0 "a,c" "$M"
set_case job-added          0 "a,b,c" "$M"
set_case job-gone           0 "a" "$M"
set_case no-marker          0 "a,b" "Nightly #7 concluded failure. No marker here."
set_case order-insensitive  1 "b,a" "$M"
set_case spaces-tolerated   1 "a, b" "<!--nightly-failed-jobs:  b , a  -->"
set_case real-job-names     1 "engine-its,container-its" "<!-- nightly-failed-jobs: container-its,engine-its -->"
set_case prefix-is-not-same 0 "engine-its" "<!-- nightly-failed-jobs: engine-its-2 -->"
set_case empty-same         1 "" "<!-- nightly-failed-jobs:  -->"
set_case empty-vs-some      0 "" "$M"
set_case newest-marker-wins 1 "a,c" "$M
later comment
<!-- nightly-failed-jobs: a,c -->"
set_case old-marker-ignored 0 "a,b" "$M
<!-- nightly-failed-jobs: a,c -->"
got=0; bash "$HELPER" < /dev/null > /dev/null 2>&1 || got=$?
if [ "$got" = 2 ]; then ok; else no "no-argument: exit $got, want 2"; fi

# ---- the real tree ----
jobs_of() { sed -n '/^jobs:/,$ s/^  \([a-z0-9-]*\):$/\1/p' "$1" 2> /dev/null; }
block_of() { sed -n "/^  $2:\$/,/^  [a-z0-9-]*:\$/p" "$1" 2> /dev/null; }
has() { if grep -qE -- "$2" <<< "$1"; then ok; else no "$3"; fi; }
hasnt() { if grep -qE -- "$2" <<< "$1"; then no "$3"; else ok; fi; }

nightly=.github/workflows/nightly.yml
sc=.github/workflows/supply-chain.yml
wd=.github/workflows/nightly-watchdog.yml

hasnt "$(jobs_of "$nightly")" '^supply-chain' "nightly.yml still has a supply-chain* job"
hasnt "$(cat "$nightly")" 'triage-drill' "nightly.yml still mentions triage-drill (the dispatch input or a job's if:)"
has "$(jobs_of "$nightly")" '^engine-its$' "nightly.yml lost its engine-its job"

if [ -f "$sc" ]; then ok; else no "$sc does not exist"; fi
sc_text="$(cat "$sc" 2> /dev/null)"
has "$sc_text" '^  schedule:$' "supply-chain.yml has no schedule trigger"
has "$sc_text" '^    - cron: "[1-9][0-9]? [0-9]+ \* \* \*"' "supply-chain.yml has no daily cron off minute 0"
has "$sc_text" '^      triage-drill:$' "supply-chain.yml has no triage-drill dispatch input"
has "$sc_text" '^  group: supply-chain$' "supply-chain.yml has no concurrency group of its own"
tag() { sed -n 's/^  CI_LIB_TAG: *\([^ ]*\).*/\1/p' "$1" 2> /dev/null; }
if [ -n "$(tag "$sc")" ] && [ "$(tag "$sc")" = "$(tag .github/workflows/ci.yml)" ]; then ok
else no "supply-chain.yml CI_LIB_TAG '$(tag "$sc")' is not ci.yml's '$(tag .github/workflows/ci.yml)'"; fi

scan="$(block_of "$sc" supply-chain)"
has "$scan" 'uses: \./\.github/actions/supply-chain$' "supply-chain.yml job supply-chain does not use the composite action"
has "$scan" 'file-issue: "true"' "supply-chain.yml job supply-chain does not set file-issue true"
has "$scan" 'issues: write' "supply-chain.yml job supply-chain may not write the advisory issue"
has "$scan" "if: .*!contains\(.*inputs\.triage-drill" "supply-chain.yml job supply-chain is not skipped on a drill dispatch"

drill="$(block_of "$sc" supply-chain-triage-drill)"
has "$drill" 'gate\.sh ci-nightly' "supply-chain.yml drill job does not run gate.sh ci-nightly"
has "$drill" 'CI_PART: supply-chain-triage-drill$' "supply-chain.yml drill job does not set CI_PART: supply-chain-triage-drill"
has "$drill" 'CI_TRIAGE_DRILL: \$\{\{ inputs\.triage-drill \}\}' "supply-chain.yml drill job does not pass the dispatch input as CI_TRIAGE_DRILL"
has "$drill" "if: github\.event_name == 'workflow_dispatch' && contains\(" "supply-chain.yml drill job is not limited to a drill dispatch"
has "$(cat ci/contract.sh)" 'ci-nightly:supply-chain-triage-drill[|)]' "ci/contract.sh lost the supply-chain-triage-drill part"

wd_text="$(cat "$wd")"
has "$wd_text" 'uses: actions/checkout@' "the watchdog does not check out the repo (it needs the helper)"
has "$wd_text" 'bash scripts/nightly-failed-set\.sh ' "the watchdog does not call scripts/nightly-failed-set.sh"
has "$wd_text" '<!-- nightly-failed-jobs: ' "the watchdog does not write the nightly-failed-jobs marker"
hasnt "$wd_text" 'RED_MARKER.*not opening a duplicate' "the watchdog still stops silently on an open 'Nightly is red' issue"
hasnt "$(grep -v '^ *#' <<< "$wd_text")" 'supply-chain' "the watchdog still names supply-chain as nightly coverage"

has "$(cat .github/workflows/supply-chain-pr.yml)" '^      - \.github/workflows/supply-chain\.yml$' "supply-chain-pr.yml path filter does not list supply-chain.yml"
has "$(grep '^WORKFLOWS=' scripts/ci-status.sh)" '[" ]supply-chain\.yml[" ]' "scripts/ci-status.sh WORKFLOWS has no supply-chain.yml row"

echo "nightly-split-selftest: $pass passed, $fail failed"
[ "$fail" = 0 ]
