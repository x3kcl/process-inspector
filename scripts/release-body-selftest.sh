#!/usr/bin/env bash
# Selftest for scripts/release-body.sh (renders the GitHub Release body) and
# scripts/check-release-body.sh (proves every `docker compose` command in a body resolves against
# the compose file a reader downloads, with nothing set but what the command itself sets).
# Fixture cases first, the rendered body last.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RENDER="$ROOT/scripts/release-body.sh"
CHECK="$ROOT/scripts/check-release-body.sh"

if ! docker compose version >/dev/null 2>&1; then
  if [ -n "${CI_EVENT:-}" ]; then echo "FAIL docker compose is missing on a CI runner"; exit 1; fi
  echo "SKIP release-body-selftest: docker compose is not installed (CI runs it)"; exit 0
fi

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

# the directory a reader ends up with after the curl line: the compose file and nothing else
DIR="$TMP/download"; mkdir "$DIR"
cp "$ROOT/docker/docker-compose.release.yml" "$DIR/"

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# check_ NAME WANT_EXIT BODY_FILE -> runs the checker, compares the exit code, keeps the output
check_() {
  local name="$1" want="$2" body="$3"
  bash "$CHECK" "$body" "$DIR" >"$TMP/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got want $want"; sed 's/^/     /' "$TMP/$name.out"; fi
}

# body_ NAME LINES... -> a body file with the given lines inside one bash fence
body_() {
  local f="$TMP/$1.md"; shift
  { echo "Quick start:"; echo '```bash'; printf '%s\n' "$@"; echo '```'; echo "Images: none"; } >"$f"
  echo "$f"
}

GOOD='PI_VERSION=9.9.9 INSPECTOR_DEV_PASSWORD=pick-one docker compose -f docker-compose.release.yml up -d'
NOPW='PI_VERSION=9.9.9 docker compose -f docker-compose.release.yml up -d'

check_ fixture-with-password 0 "$(body_ good "$GOOD")"
check_ fixture-no-password   1 "$(body_ nopw "$NOPW")"
grep -qF "$NOPW" "$TMP/fixture-no-password.out" && ok finding-names-the-line \
  || bad "finding-names-the-line: $(cat "$TMP/fixture-no-password.out")"

# the caller's environment must not rescue a broken command: the reader's shell has none of it
INSPECTOR_DEV_PASSWORD=from-the-runner check_ caller-env-does-not-leak 1 "$TMP/nopw.md"

# one good line does not excuse a bad one; a non-compose line (curl) is never run
check_ one-bad-of-two 1 "$(body_ two "$GOOD" "$NOPW")"
check_ curl-line-not-run 0 "$(body_ curl 'curl -LO https://invalid.invalid/never-fetched.yml' "$GOOD")"

# a compose command outside a bash fence is prose, not something a reader pastes
printf '%s\n' "Do not run:" "$NOPW" '```bash' "$GOOD" '```' >"$TMP/prose.md"
check_ outside-fence-ignored 0 "$TMP/prose.md"

# a body with no compose command at all checked nothing: that is a failure, not a pass
check_ no-compose-command 1 "$(body_ none 'echo hello')"

# only `up -d` is rewritten to `config -q`; any other compose command is refused, never executed
check_ other-compose-command-refused 1 "$(body_ down 'docker compose -f docker-compose.release.yml down -v')"

# the rendered body: the image tag has no leading v, the download URL keeps it, digests are shown
BODY="$TMP/rendered.md"
if bash "$RENDER" v9.9.9 owner/repo sha256:a sha256:b >"$BODY" 2>"$TMP/render.err"; then ok render-exits-0
else bad "render-exits-0: $(cat "$TMP/render.err")"; fi
has() { if grep -qF -- "$2" "$BODY"; then ok "$1"; else bad "$1: rendered body lacks '$2'"; fi; }
has image-tag-without-v      'PI_VERSION=9.9.9 '
has download-url-keeps-v     'https://github.com/owner/repo/releases/download/v9.9.9/docker-compose.release.yml'
has bff-digest               'ghcr.io/owner/repo-bff@sha256:a'
has web-digest               'ghcr.io/owner/repo-web@sha256:b'
if grep -qF 'PI_VERSION=v' "$BODY"; then bad "no-v-in-image-tag: $(grep -F 'PI_VERSION=v' "$BODY")"; else ok no-v-in-image-tag; fi
check_ rendered-body-resolves 0 "$BODY"

# #844: the body carries an upgrade-notes block that links CHANGELOG.md at the released tag
# (the tag, not main: the notes a reader opens must be the ones that shipped with this release)
has upgrade-notes-heading    '### Upgrade notes'
has changelog-link-at-tag    'https://github.com/owner/repo/blob/v9.9.9/CHANGELOG.md'
if grep -qF 'blob/main/CHANGELOG.md' "$BODY"; then bad "changelog-link-not-main: $(grep -F 'blob/main/CHANGELOG.md' "$BODY")"; else ok changelog-link-not-main; fi
