#!/usr/bin/env bash
# observability-bundle.sh <out.tar.gz> — pack the alert rules, the Grafana dashboards with their
# provisioning files and the sample scrape config (#943) in the repository layout under one
# folder, process-inspector-observability/. release.yml attaches the result to the GitHub Release
# as process-inspector-observability.tar.gz.
#
# Whole directories (deploy/prometheus, deploy/grafana), so a rule file or dashboard added later
# ships without a change here. Left out: the rule unit test and the demo scrape config (dev
# password, compose service name), which are of use in a clone only.
# `git archive` of HEAD: only committed files, so a password file or an uncommitted edit in the
# working directory never gets in.
# Exit: 0 written; 1 git failed; 2 usage. Selftest: scripts/observability-bundle-selftest.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "usage: observability-bundle.sh <out.tar.gz>" >&2
  exit 2
fi
case "$1" in /*) OUT="$1" ;; *) OUT="$PWD/$1" ;; esac

git -C "$ROOT" archive --format=tar.gz --prefix=process-inspector-observability/ -o "$OUT" HEAD \
  deploy/prometheus deploy/grafana \
  ':(exclude)deploy/prometheus/alert-rules.test.yml' ':(exclude)deploy/prometheus/prometheus.demo.yml' || exit 1
echo "observability-bundle: wrote $OUT"
