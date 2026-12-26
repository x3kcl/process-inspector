#!/usr/bin/env bash
#
# seed-selftest.sh — pins what docker/seed.sh adds for the demo (#874) and that a second run adds
# none of it again. docker/seed.sh runs for real; only `curl` is replaced by a stateful fake, first
# on PATH, that answers like a Flowable REST engine: a definition exists once its file was posted
# (the key is read from the posted file), an instance is running once started, and a heatProbe
# instance is finished once its message was delivered. Every call is written to a log as one event
# line; a URL the fake does not know is logged as UNKNOWN and fails like `curl -f` on a 404.
#
# Pinned on a 6.8.0 engine: a second version of acmeLeaveRequest, one running demoRecurringTimer,
# five finished heatProbe runs (only the missing ones are started), one demoCaseDetail case on the
# CMMN API next to the process API (`/service` or `/process-api` -> `/cmmn-api`). On 6.3.0: none of
# it. Without a CMMN API: the rest still lands and the seed stays green. ci/contract.sh lint runs it.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
fail=0
no() { echo "seed-selftest: $*" >&2; fail=1; }
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"

cat > "$tmp/bin/curl" <<'PY'
#!/usr/bin/env python3
import json, os, re, sys

args, url, method, body, upload = sys.argv[1:], None, None, None, None
i = 0
while i < len(args):
    a = args[i]
    if a.startswith("http"):
        url = a
    elif a in ("-X", "-d", "-F", "-H", "-u", "-o", "-w", "--connect-timeout", "--max-time") or (
        a.startswith("-") and not a.startswith("--") and a.endswith("u")
    ):
        i += 1
        if a == "-X":
            method = args[i]
        elif a == "-d":
            body = args[i]
        elif a == "-F":
            upload = args[i].split("@", 1)[1]
    i += 1
method = method or ("POST" if body is not None or upload else "GET")

state_file = os.environ["FAKE_STATE"]
state = {"versions": {}, "instances": [], "caseDefs": {}, "cases": []}
if os.path.exists(state_file):
    with open(state_file) as f:
        state = json.load(f)


def log(line):
    with open(os.environ["FAKE_LOG"], "a") as f:
        f.write(line + "\n")


def done(answer):
    with open(state_file, "w") as f:
        json.dump(state, f)
    print(json.dumps(answer))
    sys.exit(0)


def unknown():
    log("UNKNOWN %s %s" % (method, url))
    sys.exit(22)


path, _, query = url.partition("?")
q = dict(p.split("=", 1) for p in query.split("&") if "=" in p)
total = lambda n: {"total": n, "data": []}
instances = state["instances"]
count = lambda key, status: sum(1 for x in instances if x["key"] == key and x["status"] == status)

if "/cmmn-api/" in path:
    if os.environ.get("FAKE_NO_CMMN") == "1":
        sys.exit(22)
    base, rest = path.split("/cmmn-api/", 1)
    if method == "GET" and rest == "cmmn-repository/case-definitions":
        done(total(state["caseDefs"].get(q.get("key"), 0)))
    if method == "POST" and rest == "cmmn-repository/deployments" and upload:
        key = re.search(r'<cmmn:case id="([^"]+)"', open(upload).read()).group(1)
        state["caseDefs"][key] = state["caseDefs"].get(key, 0) + 1
        log("CMMN-DEPLOY %s %s %s" % (path, os.path.basename(upload), key))
        done({"id": "cmmn-dep"})
    if method == "GET" and rest == "cmmn-runtime/case-instances":
        done(total(state["cases"].count(q.get("caseDefinitionKey"))))
    if method == "POST" and rest == "cmmn-runtime/case-instances":
        key = json.loads(body)["caseDefinitionKey"]
        if not state["caseDefs"].get(key):
            unknown()
        state["cases"].append(key)
        log("CASE-START %s %s" % (path, key))
        done({"id": "c%d" % len(state["cases"])})
    unknown()

m = re.search(r"/(management|repository|runtime|query|history)/(.*)$", path)
if not m:
    unknown()
rest = m.group(1) + "/" + m.group(2)

if rest == "management/engine":
    done({"version": os.environ["FAKE_VERSION"]})
if method == "GET" and rest == "repository/process-definitions":
    have = state["versions"].get(q.get("key"), 0)
    done(total(1 if have >= int(q.get("version", "1")) else 0))
if method == "POST" and rest == "repository/deployments" and upload:
    key = re.search(r'<process id="([^"]+)"', open(upload).read()).group(1)
    state["versions"][key] = state["versions"].get(key, 0) + 1
    log("DEPLOY %s %s v%d" % (os.path.basename(upload), key, state["versions"][key]))
    done({"id": "dep"})
if method == "POST" and rest == "runtime/process-instances":
    start = json.loads(body)
    key = start["processDefinitionKey"]
    if not state["versions"].get(key):
        unknown()
    pid = "p%d" % (len(instances) + 1)
    instances.append({"id": pid, "key": key, "bk": start.get("businessKey"), "status": "running"})
    log("START %s" % key)
    done({"id": pid})
if method == "PUT" and rest.startswith("runtime/process-instances/"):
    done({})
if method == "GET" and rest == "runtime/process-instances":
    done(total(count(q.get("processDefinitionKey"), "running")))
if method == "POST" and rest == "query/process-instances":
    want = json.loads(body)
    done(total(sum(1 for x in instances
                   if x["key"] == want["processDefinitionKey"]
                   # like the engine: an unknown filter field is ignored, not refused
                   and x["bk"] == want.get("processBusinessKey", x["bk"]))))
if method == "GET" and rest == "runtime/tasks":
    done({"data": []})
if method == "GET" and rest == "runtime/executions":
    if "processInstanceId" in q:
        done({"data": [{"id": "e-" + q["processInstanceId"]}]})
    done({"data": [{"id": "e-" + x["id"]} for x in instances
                   if x["key"] == q.get("processDefinitionKey") and x["status"] == "running"]})
if method == "PUT" and rest.startswith("runtime/executions/e-"):
    if json.loads(body).get("action") == "messageEventReceived":
        for x in instances:
            if x["id"] == rest.rsplit("e-", 1)[1]:
                x["status"] = "finished"
    done({})
if method == "GET" and rest == "history/historic-process-instances" and q.get("finished") == "true":
    done(total(count(q.get("processDefinitionKey"), "finished")))
unknown()
PY
chmod +x "$tmp/bin/curl"

# seed <scenario> <engine version> <base url> [VAR=value ...] — one docker/seed.sh run against the fake
seed() {
  local name="$1" version="$2" url="$3"; shift 3
  env PATH="$tmp/bin:$PATH" FAKE_STATE="$tmp/$name.json" FAKE_LOG="$tmp/$name.log" FAKE_VERSION="$version" \
    SEED_POLL_SECONDS=0 "$@" bash docker/seed.sh "$url" > "$tmp/$name.out" 2>&1 \
    || no "$name: docker/seed.sh exited $? — $(tail -2 "$tmp/$name.out" | tr '\n' ' ')"
}
# events <scenario> <pattern> — how many log lines match the pattern
events() { grep -cE -- "$2" "$tmp/$1.log" 2>/dev/null || true; }
# want <scenario> <label> <expected count> <pattern>
want() {
  local got; got="$(events "$1" "$4")"
  [ "$got" = "$3" ] || no "$1: want $3 x $2, got $got"
}
# the items of #874, each with the count one or many seed runs must leave behind
want_new_items() { # scenario cmmn-base
  want "$1" "second acmeLeaveRequest version deployed" 1 '^DEPLOY acme-leave-request-v2\.bpmn20\.xml acmeLeaveRequest v2$'
  want "$1" "demoRecurringTimer started" 1 '^START demoRecurringTimer$'
  want "$1" "heatProbe started" 5 '^START heatProbe$'
  want "$1" "demoCaseDetail deployed on $2" 1 "^CMMN-DEPLOY $2/cmmn-repository/deployments demo-case-detail\.cmmn\.xml demoCaseDetail\$"
  want "$1" "demoCaseDetail case started on $2" 1 "^CASE-START $2/cmmn-runtime/case-instances demoCaseDetail\$"
  want "$1" "call the fake engine does not know" 0 '^UNKNOWN'
}
hostile() { python3 -c 'import json,sys; print(sum(1 for x in json.load(open(sys.argv[1]))["instances"] if (x["bk"] or "").startswith("<img")))' "$tmp/$1.json"; }
finished_heat() { python3 -c 'import json,sys; print(sum(1 for x in json.load(open(sys.argv[1]))["instances"] if x["key"] == "heatProbe" and x["status"] == "finished"))' "$tmp/$1.json"; }

# 1. A 6.8 engine: the first run adds every item; the five heat runs are driven to their end.
A=http://engine-a/flowable-rest
seed a 6.8.0 "$A/service"
want_new_items a "$A/cmmn-api"
[ "$(finished_heat a)" = 5 ] || no "a: want 5 finished heatProbe runs, got $(finished_heat a)"
# the per-run arcs still start (the seed header: instance starts repeat by design)
want a "demoOrder started" 1 '^START demoOrder$'
[ "$(hostile a)" = 1 ] || no "a: want 1 hostile-text fixture next to other demoUserTask instances, got $(hostile a)"

# 2. The second run on the same engine adds none of the new items again.
seed a 6.8.0 "$A/service"
want_new_items a "$A/cmmn-api"
want a "demoOrder started after two runs" 2 '^START demoOrder$'
[ "$(hostile a)" = 1 ] || no "a: want 1 hostile-text fixture after two runs, got $(hostile a)"

# 3. An embedded engine (Boot layout): the CMMN API sits next to /process-api. Three heat runs are
#    already finished there, so only the two missing ones are started.
B=http://engine-b
python3 - "$tmp/b.json" <<'PY'
import json, sys
done = [{"id": "p%d" % n, "key": "heatProbe", "bk": None, "status": "finished"} for n in (1, 2, 3)]
json.dump({"versions": {"heatProbe": 1}, "instances": done, "caseDefs": {}, "cases": []}, open(sys.argv[1], "w"))
PY
seed b 6.8.0 "$B/process-api"
want b "heatProbe started with 3 of 5 finished" 2 '^START heatProbe$'
[ "$(finished_heat b)" = 5 ] || no "b: want 5 finished heatProbe runs, got $(finished_heat b)"
want b "demoCaseDetail deployed next to /process-api" 1 "^CMMN-DEPLOY $B/cmmn-api/cmmn-repository/deployments "
want b "call the fake engine does not know" 0 '^UNKNOWN'

# 4. A 6.3 engine gets none of it (the fixtures are gated to 6.8+, like the ACME suite).
seed legacy 6.3.0 "http://legacy/flowable-rest/service"
want legacy "new item on 6.3" 0 '^(DEPLOY acme-leave-request-v2|START demoRecurringTimer|START heatProbe|CMMN-DEPLOY|CASE-START)'
want legacy "demoOrder started" 1 '^START demoOrder$'

# 5. No CMMN API behind the engine: the seed stays green and the process items still land.
seed nocmmn 6.8.0 "http://plain/flowable-rest/service" FAKE_NO_CMMN=1
want nocmmn "CMMN call answered" 0 '^(CMMN-DEPLOY|CASE-START)'
want nocmmn "second acmeLeaveRequest version deployed" 1 '^DEPLOY acme-leave-request-v2\.bpmn20\.xml acmeLeaveRequest v2$'
want nocmmn "demoRecurringTimer started" 1 '^START demoRecurringTimer$'
want nocmmn "heatProbe started" 5 '^START heatProbe$'

[ "$fail" = 0 ] && echo "seed-selftest: ok"
exit "$fail"
