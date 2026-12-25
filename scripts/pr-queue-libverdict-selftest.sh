#!/usr/bin/env bash
# Offline selftest for pr-queue.sh taking the queue verdict from ci-lib's mq/pr_status.py (#882, #792).
# A stub pr_status.py (PQ_PR_STATUS) logs its arguments and replays a fixture: one JSON line and an exit code.
# A stubbed `curl` on PATH serves the pull request, as in pr-queue-selftest.sh.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir "$T/bin"
cat > "$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
u=""
while [[ $# -gt 0 ]]; do
  case "$1" in http*) u="$1" ;; esac; shift
done
case "$u" in
  */actions/runs*) echo '{"workflow_runs":[{"path":".github/workflows/ci.yml","status":"completed","conclusion":"success"}]}' ;;
  */issues/*/comments*) cat "$FIX/comments.json" ;;
  */pulls/*) echo '{"head":{"sha":"abc"},"merged":false,"labels":[{"name":"queue"}]}' ;;
esac
STUB
cat > "$T/pr_status.py" <<'STUB'
import os, sys
fix = os.environ["FIX"]
with open(os.path.join(fix, "lib-calls"), "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\n")
with open(os.path.join(fix, "lib-token"), "w") as f:
    f.write("yes" if os.environ.get("FORGE_TOKEN") == "selftest-token" else "no")
print(open(os.path.join(fix, "lib.json")).read(), end="")
sys.exit(int(open(os.path.join(fix, "lib.rc")).read()))
STUB
chmod +x "$T/bin/curl"
export FIX="$T" PATH="$T/bin:$PATH" GITHUB_PERSONAL_ACCESS_TOKEN=selftest-token PQ_SLUG=o/r PQ_INTERVAL=0 PQ_TIMEOUT=0
export PQ_PR_STATUS="$T/pr_status.py"

fail=0
REFUSED='{"v":1,"code":"same-tree-red","head":"abc","state":"refused","what":"This head has the same files as an earlier head that failed CI.","remedy":"see docs/landing-rules.md","pr":7}'
WAITING='{"code":"","head":"abc","state":"waiting","pr":7}'
# lib <exit code> <json line>: what the stub pr_status.py answers; the comments carry no refusal
lib() {
  rm -f "$T/lib-calls" "$T/lib-token"
  echo "$1" > "$T/lib.rc"; echo "$2" > "$T/lib.json"
  echo '[{"body":"no refusal here"}]' > "$T/comments.json"
}
# check <name> <want-exit> <args...>
check() {
  local name="$1" want="$2"; shift 2
  out="$("$ROOT/scripts/pr-queue.sh" "$@" 2>&1)"; rc=$?
  [[ $rc == "$want" ]] || { echo "FAIL $name: exit $rc (want $want)"; fail=1; }
  if grep -q selftest-token <<<"$out"; then echo "FAIL $name: token echoed"; fail=1; fi
}
# says <name> <text>: the output of the last check holds <text>
says() { grep -qF -- "$2" <<<"$out" || { echo "FAIL $1: output lacks '$2'"; fail=1; }; }

lib 3 "$REFUSED"; check "refused verdict ends --watch with 1" 1 --watch 7
says "refused verdict names its code" "same-tree-red"
says "refused verdict prints what is true" "This head has the same files as an earlier head that failed CI."
says "refused verdict prints the remedy" "see docs/landing-rules.md"
[[ "$(head -1 "$T/lib-calls" 2>/dev/null)" == "7 --repo o/r --forge github --json" ]] \
  || { echo "FAIL pr_status.py arguments: '$(head -1 "$T/lib-calls" 2>/dev/null)' (want '7 --repo o/r --forge github --json')"; fail=1; }
[[ "$(cat "$T/lib-token" 2>/dev/null)" == yes ]] || { echo "FAIL the token did not reach pr_status.py as \$FORGE_TOKEN"; fail=1; }

lib 3 "$REFUSED"; check "status with a refused verdict exits 0" 0 --status 7
says "status shows the verdict code" "refused: same-tree-red"

lib 4 "$WAITING"; check "waiting verdict keeps watching until the timeout" 3 --watch 7
[[ -s "$T/lib-calls" ]] || { echo "FAIL waiting: pr_status.py was not called"; fail=1; }

# a withdrawn verdict for the head while the label is back on: pr_status.py says waiting, and that answer counts
lib 4 "$WAITING"
echo '[{"body":"x\n<!-- mq-verdict {\"v\":1,\"code\":\"withdrawn\",\"head\":\"abc\",\"state\":\"refused\"} -->"}]' > "$T/comments.json"
check "pr_status.py decides, not the comment scan" 3 --watch 7

lib 1 ""; check "forge unreadable in pr_status.py exits 2" 2 --watch 7
lib 2 ""; check "usage error in pr_status.py exits 2" 2 --watch 7
lib 1 ""; check "forge unreadable in pr_status.py exits 2 for --status" 2 --status 7

# no library at that path: the comment scan of pr-queue.sh itself still answers
lib 3 "$REFUSED"; export PQ_PR_STATUS="$T/absent.py"
echo '[{"body":"merge queue: head abc is not RED-first\nmq-red-first:abc"}]' > "$T/comments.json"
check "without the library the marker scan still ends --watch with 1" 1 --watch 7
says "fallback prints the comment" "not RED-first"
[[ ! -e "$T/lib-calls" ]] || { echo "FAIL fallback: the stub was called although PQ_PR_STATUS names no file"; fail=1; }

[[ $fail == 0 ]] && echo "pr-queue-libverdict-selftest: ok"
exit $fail
