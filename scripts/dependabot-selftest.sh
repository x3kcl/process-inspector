#!/usr/bin/env bash
#
# dependabot-selftest.sh — pins what .github/dependabot.yml must cover (#841). Text checks, no network.
#   1. every directory under .github/actions that holds an action.yml is scanned by a github-actions
#      entry (directory "/" reads only .github/workflows and a root action.yml, not composite actions)
#   2. every tracked directory that holds a Dockerfile has a docker entry
#   3. a Dockerfile that builds FROM node: has an ignore on node for the non-LTS majors 25 and 27
#   4. a Dockerfile that builds FROM maven: has an ignore on maven for major and minor updates
#      (the tag carries the JDK; the JDK moves by hand, together with the pom)
# Fixture trees first (a good one, then one planted fault per rule), the real tree last.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
PASS=0; FAIL=0

# violations TREE git|find -> one line per violation, nothing when the tree is covered
violations() {
  python3 - "$1" "$2" <<'PY'
import os, re, subprocess, sys

root, mode = sys.argv[1], sys.argv[2]
text = open(os.path.join(root, ".github/dependabot.yml")).read()
text = re.sub(r"(?m)^\s*#.*\n", "", text)

if mode == "git":
    files = subprocess.run(["git", "-C", root, "ls-files"], capture_output=True, text=True, check=True).stdout.split("\n")
else:
    files = [os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs]


def directories(entry):
    one = re.search(r"(?m)^    directory:\s*(\S+)", entry)
    if one:
        return [one.group(1).strip("\"'")]
    many = re.search(r"(?m)^    directories:((?:.*\S.*)|(?:\s*\n\s+- .*)+)", entry)
    return re.findall(r"/[^\"',\]\s]*", many.group(1)) if many else []


def ignores(entry):
    block = re.search(r"(?ms)^    ignore:\n(.*?)(?=^    \S|\Z)", entry)
    items = re.split(r"- dependency-name:\s*", block.group(1))[1:] if block else []
    return {item.split()[0].strip("\"'"): item for item in items}


entries = [
    (e.split()[0].strip("\"'"), directories(e), ignores(e))
    for e in re.split(r"(?m)^  - package-ecosystem:\s*", text)[1:]
]


def covering(ecosystem, directory):
    path = "/" + directory
    for eco, patterns, ign in entries:
        for pattern in patterns:
            regex = re.escape(pattern.rstrip("/") or "/").replace(r"\*", "[^/]*")
            if eco == ecosystem and re.fullmatch(regex, path.rstrip("/") or "/"):
                return ign
    return None


for f in sorted(files):
    directory, name = os.path.split(f)
    if directory.startswith(".github/actions/") and name in ("action.yml", "action.yaml"):
        if covering("github-actions", directory) is None:
            print(f"{directory} not covered by a github-actions entry")
    if name != "Dockerfile":
        continue
    where = "/" + directory
    ign = covering("docker", directory)
    if ign is None:
        print(f"{where} has a Dockerfile but no docker entry")
        continue
    images = re.findall(r"(?m)^FROM\s+(?:\S+/)?([^\s:/]+):", open(os.path.join(root, f)).read())
    if "node" in images:
        versions = re.search(r"versions:(.*)", ign.get("node", ""))
        for major in ("25", "27"):
            if not (versions and re.search(rf"\b{major}\b", versions.group(1))):
                print(f"{where} builds FROM node but does not ignore node {major} (non-LTS)")
    if "maven" in images:
        for level in ("semver-major", "semver-minor"):
            if f"version-update:{level}" not in ign.get("maven", ""):
                print(f"{where} builds FROM maven but does not ignore maven {level} updates")
PY
}

# fixture NAME -> a tree with one composite action, a node image and a maven image, fully covered
fixture() {
  local t="$TMP/$1"
  mkdir -p "$t/.github/actions/build" "$t/.github/workflows" "$t/web" "$t/node_modules"
  echo 'runs: {using: composite}' > "$t/.github/actions/build/action.yml"
  printf 'FROM maven:3.9-eclipse-temurin-25 AS build\nFROM eclipse-temurin:25-jre-alpine\n' > "$t/Dockerfile"
  printf 'FROM node:24-alpine AS build\nFROM nginx:1.31-alpine\n' > "$t/web/Dockerfile"
  cat > "$t/.github/dependabot.yml" <<'YML'
version: 2
updates:
  - package-ecosystem: github-actions
    directories: ["/", "/.github/actions/*"]
    schedule:
      interval: weekly
  - package-ecosystem: docker
    directory: /
    schedule:
      interval: weekly
    ignore:
      # the JDK moves by hand
      - dependency-name: maven
        update-types: [version-update:semver-major, version-update:semver-minor]
  - package-ecosystem: docker
    directory: /web
    schedule:
      interval: weekly
    ignore:
      - dependency-name: node
        versions: ["~> 25.0", "~> 27.0"]
YML
  echo "$t"
}

# expect NAME WANT TREE MODE: WANT is a fragment one violation line must carry, or "" for no violation
expect() {
  local name="$1" want="$2" got
  got="$(violations "$3" "$4" 2>&1)"
  if { [ -z "$want" ] && [ -z "$got" ]; } || { [ -n "$want" ] && grep -qF -- "$want" <<< "$got"; }; then
    echo "ok   $name"; PASS=$((PASS + 1))
  else
    echo "FAIL $name: want '${want:-no violation}', got:"; got="${got:-(no violation)}"
    echo "       ${got//$'\n'/$'\n'       }"
    FAIL=$((FAIL + 1))
  fi
}

t="$(fixture good)"
expect "fixture: a fully covered tree has no violation" "" "$t" find

t="$(fixture root-only)"
sed -i 's|directories: \["/", "/.github/actions/\*"\]|directory: /|' "$t/.github/dependabot.yml"
expect "fixture: directory / does not cover a composite action" \
  ".github/actions/build not covered by a github-actions entry" "$t" find

t="$(fixture block-list)"
sed -i 's|directories: \["/", "/.github/actions/\*"\]|directories:\n      - "/"\n      - "/.github/actions/build"|' \
  "$t/.github/dependabot.yml"
expect "fixture: a block list naming the action directory covers it" "" "$t" find

t="$(fixture new-dockerfile)"
mkdir -p "$t/tools/img"; echo 'FROM python:3.12-slim' > "$t/tools/img/Dockerfile"
expect "fixture: a new Dockerfile directory needs a docker entry" \
  "/tools/img has a Dockerfile but no docker entry" "$t" find

t="$(fixture node-25)"
sed -i 's|versions: \["~> 25.0", "~> 27.0"\]|versions: ["~> 27.0"]|' "$t/.github/dependabot.yml"
expect "fixture: node without an ignore for 25" "/web builds FROM node but does not ignore node 25" "$t" find

t="$(fixture node-none)"
sed -i '/dependency-name: node/,$d' "$t/.github/dependabot.yml"
expect "fixture: node without any ignore names 27 too" "/web builds FROM node but does not ignore node 27" "$t" find

t="$(fixture maven-minor)"
sed -i 's|, version-update:semver-minor\]|]|' "$t/.github/dependabot.yml"
expect "fixture: maven ignoring only majors" "/ builds FROM maven but does not ignore maven semver-minor updates" "$t" find

expect "the repository's .github/dependabot.yml" "" "$ROOT" git

echo "dependabot-selftest: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
