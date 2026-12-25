#!/usr/bin/env bash
# check-release-body.sh <body.md> <dir> — proves the `docker compose` commands in a release body
# work for a reader who has only the files in <dir> and an empty environment.
#
# Every line inside a ```bash fence that contains `docker compose` is run in <dir> with ` up -d`
# replaced by ` config -q` (resolves the compose file and its ${VAR:?} checks, starts nothing)
# and a clean environment, so a variable set on the runner cannot hide one the command forgot.
# Other lines (curl, comments) are never run. A compose line without ` up -d` is refused, not
# executed. Exit 0 = all lines resolve, 1 = a finding (names the line), 2 = usage.
set -uo pipefail
[ $# -eq 2 ] && [ -f "$1" ] && [ -d "$2" ] || { echo "usage: check-release-body.sh <body.md> <dir>" >&2; exit 2; }
BODY="$1" DIR="$2"

fail=0 count=0 in_fence=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    '```bash'*) in_fence=1; continue ;;
    '```'*) in_fence=0; continue ;;
  esac
  [ "$in_fence" = 1 ] || continue
  case "$line" in *'docker compose'*) ;; *) continue ;; esac
  count=$((count + 1))
  case "$line" in
    *' up -d'*) ;;
    *) echo "FAIL not an 'up -d' command, refusing to run it: $line"; fail=1; continue ;;
  esac
  if out="$(cd "$DIR" && env -i PATH="$PATH" HOME="${HOME:-/}" bash -c "${line// up -d/ config -q}" 2>&1)"; then
    echo "ok   $line"
  else
    echo "FAIL $line"; printf '%s\n' "$out" | sed 's/^/     /'; fail=1
  fi
done <"$BODY"

[ "$count" -gt 0 ] || { echo "FAIL no 'docker compose' command inside a \`\`\`bash fence in $BODY"; fail=1; }
exit "$fail"
