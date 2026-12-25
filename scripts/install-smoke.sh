#!/usr/bin/env bash
# install-smoke.sh demo — start the PUBLISHED images the way a first user does and prove the
# result is a working install (#886): the release compose file alone in an empty directory,
# `--profile demo` (two engines and the seed image), then wait until the sign-in works and the
# triage page shows at least one error group with every engine reachable.
#
#   PI_VERSION=sha-abc1234 bash scripts/install-smoke.sh demo
#
# Reads: PI_VERSION / PI_REGISTRY (passed through to the compose file, which has the defaults),
#   PI_CI_SLOT (compose project pi-smoke-s<slot>, default 1) and PI_E2E_PORT (the UI port is the
#   first free one in the 20 ports from there, default 4173) so two runner slots can run it at
#   once, INSTALL_SMOKE_BUDGET (seconds to wait, default 600), INSTALL_SMOKE_INTERVAL (seconds
#   between polls, default 5), INSTALL_SMOKE_PULL (compose pull policy, default always;
#   `missing` to try images that exist only locally).
# Exit: 0 working install; 1 not working (a TIMEOUT line and the container logs say why);
#   2 usage. The stack and its volume are removed on every path.
# Selftest: scripts/install-smoke-selftest.sh.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/lib/install-smoke-lib.sh
. "$ROOT/scripts/lib/install-smoke-lib.sh"

if [ $# -ne 1 ] || [ "$1" != demo ]; then
  echo "usage: install-smoke.sh demo" >&2
  exit 2
fi

PROJECT="pi-smoke-s${PI_CI_SLOT:-1}"
BUDGET="${INSTALL_SMOKE_BUDGET:-600}"
PI_HTTP_PORT="$("$ROOT/scripts/free-port.sh" "${PI_E2E_PORT:-4173}" 20)" || exit 1
INSPECTOR_DEV_PASSWORD="smoke-$RANDOM$RANDOM"
export PI_HTTP_PORT INSPECTOR_DEV_PASSWORD

# what a reader has after the download: the compose file and nothing else
WORK="$(mktemp -d)"
mkdir "$WORK/download"
cp "$ROOT/docker/docker-compose.release.yml" "$WORK/download/"
compose() { docker compose -p "$PROJECT" -f "$WORK/download/docker-compose.release.yml" --profile demo "$@"; }
cleanup() {
  local rc=$?
  compose down -v >/dev/null 2>&1
  rm -rf "$WORK"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM # a cancelled job still tears its stack down

fail() {
  echo "$1"
  echo "──────── container logs (last 200 lines each) ────────"
  compose logs --no-color --tail 200 2>&1
  exit 1
}

echo "install-smoke: project $PROJECT, UI port $PI_HTTP_PORT, images ${PI_REGISTRY:-<compose default>} : ${PI_VERSION:-<compose default>}"
compose up -d --pull "${INSTALL_SMOKE_PULL:-always}" || fail "FAIL docker compose up did not start the stack"

if smoke_wait "http://127.0.0.1:$PI_HTTP_PORT" "operator:$INSPECTOR_DEV_PASSWORD" "$WORK" "$BUDGET" "${INSTALL_SMOKE_INTERVAL:-5}"; then
  echo "OK   working install after ${SECONDS}s ($SMOKE_STATE)"
else
  fail "TIMEOUT no working install after ${BUDGET}s: $SMOKE_STATE"
fi
