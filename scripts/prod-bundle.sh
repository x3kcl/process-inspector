#!/usr/bin/env bash
# prod-bundle.sh <out.tar.gz> — pack what docs/INSTALL.md needs without a clone (#919):
# docker/docker-compose.prod.yml, docker/prod/ and deploy/sql/audit-roles.sql, in the repository
# layout under one folder, process-inspector-prod/. release.yml attaches the result to the GitHub
# Release as process-inspector-prod.tar.gz.
#
# `git archive` of HEAD: only committed files, so an env file, a key or an uncommitted edit in
# the working directory never gets in.
# Exit: 0 written; 1 git failed; 2 usage. Selftest: scripts/prod-bundle-selftest.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "usage: prod-bundle.sh <out.tar.gz>" >&2
  exit 2
fi
case "$1" in /*) OUT="$1" ;; *) OUT="$PWD/$1" ;; esac

git -C "$ROOT" archive --format=tar.gz --prefix=process-inspector-prod/ -o "$OUT" HEAD \
  docker/docker-compose.prod.yml docker/prod deploy/sql/audit-roles.sql || exit 1
echo "prod-bundle: wrote $OUT"
