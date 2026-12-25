#!/usr/bin/env bash
# nightly-failed-set.sh <current-jobs-csv> — did the set of failing nightly jobs change? (#847)
# Reads the open "Nightly is red" issue text on stdin and compares the newest
# `<!-- nightly-failed-jobs: a,b -->` marker in it with the given set (order and spaces ignored).
#   exit 0  changed, or no marker yet: nightly-watchdog.yml comments and rewrites the marker
#   exit 1  same set: stay quiet
#   exit 2  usage error
set -uo pipefail
[ "$#" = 1 ] || { echo "usage: nightly-failed-set.sh <current-jobs-csv> < issue-text" >&2; exit 2; }
norm() { tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | grep -v '^$' | sort -u | paste -sd, -; }
marker="$(grep -o '<!-- *nightly-failed-jobs:[^>]*-->' | tail -1)"
[ -n "$marker" ] || exit 0
old="$(printf '%s' "$marker" | sed 's/^<!-- *nightly-failed-jobs://; s/-->$//' | norm)"
[ "$old" = "$(printf '%s' "$1" | norm)" ] && exit 1
exit 0
