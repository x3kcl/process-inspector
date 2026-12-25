#!/usr/bin/env bash
# Selftest for the image attestations of the two publish workflows (#887):
#   1. scripts/verify-image-attestations.sh, with a stubbed `gh` on PATH: provenance and SBOM
#      are verified for one image digest under BOTH registry names;
#   2. the workflow text: SHA-pinned actions, least-privilege permissions per job, one
#      attest-image step per pushed image, and the composite action that step runs.
# Fixture cases first, the real tree last.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERIFY="$ROOT/scripts/verify-image-attestations.sh"
REL="$ROOT/.github/workflows/release.yml"
EDGE="$ROOT/.github/workflows/publish-edge.yml"
CUT="$ROOT/.github/workflows/cut-release.yml"
ACT="$ROOT/.github/actions/attest-image/action.yml"

T="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$T"; [ "$FAIL" = 0 ] || exit 1' EXIT
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }
# same NAME GOT WANT
same() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: got"; printf '%s\n' "$2" | sed 's/^/     /'; echo "     want"; printf '%s\n' "$3" | sed 's/^/     /'; fi; }

# ---- 1. verify-image-attestations.sh <bff|web|seed> <sha256:digest> ----------------------------
mkdir "$T/bin"
# gh: logs the call. The first $FIX/gh-fails calls fail; so does every call whose arguments
# contain the text in $FIX/gh-never (when that file exists).
cat >"$T/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$FIX/calls"
[ -n "${GH_TOKEN:-}" ] || { echo "gh: no GH_TOKEN" >&2; exit 4; }
left="$(cat "$FIX/gh-fails" 2>/dev/null || echo 0)"
if [ "$left" -gt 0 ]; then echo $((left - 1)) >"$FIX/gh-fails"; exit 1; fi
if [ -f "$FIX/gh-never" ]; then case "$*" in *"$(cat "$FIX/gh-never")"*) exit 1 ;; esac; fi
exit 0
STUB
chmod +x "$T/bin/gh"

D="sha256:$(printf 'a%.0s' $(seq 1 64))"
PROV=https://slsa.dev/provenance/v1
SBOM=https://cyclonedx.org/bom

# verify NAME WANT_EXIT [VAR=value...] -- args...
verify() {
  local name="$1" want="$2"; shift 2
  : >"$T/calls"
  local vars=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do vars+=("$1"); shift; done
  [ $# -gt 0 ] && shift
  env -u GITHUB_REPOSITORY FIX="$T" PATH="$T/bin:$PATH" GH_TOKEN=selftest-token VERIFY_INTERVAL=0 \
    "${vars[@]+"${vars[@]}"}" bash "$VERIFY" "$@" >"$T/$name.out" 2>&1
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got want $want"; sed 's/^/     /' "$T/$name.out"; fi
}
# four LINE-PREFIX REPO IMAGE -> the four verify calls for one image, in order
four() {
  local g="oci://ghcr.io/$1-$2@$D" h="oci://docker.io/x3kcl/process-inspector-$2@$D"
  printf '%s\n' \
    "gh attestation verify $g --repo $1 --predicate-type $PROV" \
    "gh attestation verify $g --repo $1 --predicate-type $SBOM" \
    "gh attestation verify $h --repo $1 --predicate-type $PROV" \
    "gh attestation verify $h --repo $1 --predicate-type $SBOM"
}

echo 0 >"$T/gh-fails"; rm -f "$T/gh-never"
verify all-four-verify 0 GITHUB_REPOSITORY=x3kcl/process-inspector -- bff "$D"
same   all-four-verify-calls "$(cat "$T/calls")" "$(four x3kcl/process-inspector bff)"

# the ghcr name and --repo follow GITHUB_REPOSITORY (a fork); the Docker Hub name is fixed
verify repository-from-the-environment 0 GITHUB_REPOSITORY=o/r -- seed "$D"
same   repository-from-the-environment-calls "$(cat "$T/calls")" "$(four o/r seed)"
verify repository-default 0 -- web "$D"
same   repository-default-calls "$(cat "$T/calls")" "$(four x3kcl/process-inspector web)"

# a fresh attestation may not be readable at once: a failed check is tried again, VERIFY_TRIES in all
echo 2 >"$T/gh-fails"
verify retries-then-passes 0 VERIFY_TRIES=3 -- bff "$D"
same   retries-then-passes-call-count "$(wc -l <"$T/calls" | tr -d ' ')" 6
echo 3 >"$T/gh-fails"
verify gives-up-after-the-tries 1 VERIFY_TRIES=3 -- bff "$D"
echo 0 >"$T/gh-fails"

# one subject that never verifies fails the run, is named, and does not hide the other three
echo "docker.io/x3kcl/process-inspector-bff@$D --repo x3kcl/process-inspector --predicate-type $SBOM" >"$T/gh-never"
verify one-missing-attestation 1 VERIFY_TRIES=2 -- bff "$D"
same   one-missing-attestation-call-count "$(wc -l <"$T/calls" | tr -d ' ')" 5
if grep -qF "$SBOM" <<<"$(grep -E '^FAIL' "$T/one-missing-attestation.out" | grep -F "docker.io/x3kcl/process-inspector-bff@$D")"; then ok one-missing-attestation-named
else bad "one-missing-attestation-named:"; sed 's/^/     /' "$T/one-missing-attestation.out"; fi
same   only-the-missing-one-reported "$(grep -cE '^FAIL' "$T/one-missing-attestation.out")" 1
rm -f "$T/gh-never"

# usage errors verify nothing
verify unknown-image 2 -- api "$D"
same   unknown-image-no-call "$(cat "$T/calls")" ""
verify digest-without-algorithm 2 -- bff "${D#sha256:}"
verify digest-too-short 2 -- bff "sha256:abc"
same   bad-digest-no-call "$(cat "$T/calls")" ""
verify tag-instead-of-digest 2 -- bff edge
verify no-arguments 2 --
if grep -q selftest-token "$T"/*.out; then bad "token-not-echoed"; else ok token-not-echoed; fi

# ---- 2. the workflow text ------------------------------------------------------------------------
# wf CHECK FILE [ARG...] -> prints one line per finding (pins), or the value asked for
wf() {
  python3 - "$@" <<'PY'
import re, sys
check, path, args = sys.argv[1], sys.argv[2], sys.argv[3:]
try:
    text = open(path).read()
except OSError:
    print(f"{path}: missing")
    sys.exit(0)
lines = text.split("\n")

def block(start, indent):
    """key: value pairs of the mapping whose header is line `start`, children at `indent`."""
    out = {}
    if re.search(r"\{\s*\}", lines[start]):
        return out
    for l in lines[start + 1:]:
        if not l.strip() or l.strip().startswith("#"):
            continue
        if len(l) - len(l.lstrip()) < indent:
            break
        m = re.match(r"\s*([\w-]+):\s*([\w-]+)", l)
        if m:
            out[m.group(1)] = m.group(2)
    return out

def show(d):
    print(",".join(f"{k}:{v}" for k, v in sorted(d.items())) or "none")

if check == "pins":
    # every action from elsewhere is pinned to a full commit SHA, with the version as a comment
    for n, l in enumerate(lines, 1):
        m = re.match(r"\s*(?:-\s*)?uses:\s*(\S+)(.*)$", l)
        if not m or m.group(1).startswith("./"):
            continue
        if not re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", m.group(1)):
            print(f"{n}: {m.group(1)} is not pinned to a commit SHA")
        elif not re.fullmatch(r"\s+# v\d+(\.\d+)*", m.group(2)):
            print(f"{n}: {m.group(1)} has no '# v<version>' comment")
elif check == "top-permissions":
    hits = [i for i, l in enumerate(lines) if re.match(r"permissions:", l)]
    show(block(hits[0], 2)) if hits else print("absent")
elif check == "job-permissions":
    job = next((i for i, l in enumerate(lines) if l.rstrip() == f"  {args[0]}:"), None)
    if job is None:
        print("no such job")
        sys.exit(0)
    for i in range(job + 1, len(lines)):
        if re.match(r"  \S", lines[i]):
            break
        if re.match(r"    permissions:", lines[i]):
            show(block(i, 6))
            sys.exit(0)
    print("absent")
elif check == "attest-steps":
    # image=<input> digest=<input> per step that uses the composite action, in file order
    for step in re.split(r"(?m)^      - ", text):
        if not re.search(r"uses:\s*\./\.github/actions/attest-image\s*$", step, re.M):
            continue
        get = lambda k: (re.search(rf"(?m)^\s+{k}:\s*(.+?)\s*$", step) or [None, "?"])[1]
        print(f"image={get('image')} digest={get('digest')}")
elif check == "attest-calls":
    # one line per actions/attest step of the composite: registry name, kind, digest, push
    for step in re.split(r"(?m)^    - ", text):
        if not re.search(r"uses:\s*actions/attest@", step):
            continue
        get = lambda k: (re.search(rf"(?m)^\s+{k}:\s*(.+?)\s*$", step) or [None, "-"])[1]
        kind = "sbom" if re.search(r"(?m)^\s+sbom-path:", step) else "provenance"
        print(f"{get('subject-name')} {kind} digest={get('subject-digest')} push={get('push-to-registry')} record={get('create-storage-record')}")
PY
}

# fixtures for the pin rule: a tag, a branch, a short SHA and a SHA without the version comment
# are findings; a full SHA with the comment and a local action are not
cat >"$T/pins.yml" <<'YML'
    steps:
      - uses: actions/checkout@v7
      - uses: actions/checkout@main
      - uses: actions/checkout@3d3c42e
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: local
        uses: ./.github/actions/attest-image
      - name: sub-path action, major-only comment
        uses: owner/repo/sub/path@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
YML
same fixture-pin-findings "$(wf pins "$T/pins.yml" | cut -d: -f1 | tr '\n' ' ')" "2 3 4 5 "

# the real tree
for f in "$REL" "$EDGE" "$ACT"; do
  same "pinned-${f#"$ROOT"/.github/}" "$(wf pins "$f")" ""
done

# least privilege: nothing at workflow level, each job names what it needs. The attestation
# needs id-token (the signing certificate) and attestations (to store it).
same release-top-permissions "$(wf top-permissions "$REL")"  "none"
same edge-top-permissions    "$(wf top-permissions "$EDGE")" "none"
same release-job-permissions "$(wf job-permissions "$REL" publish)" "attestations:write,contents:write,id-token:write,packages:write"
same edge-job-permissions    "$(wf job-permissions "$EDGE" edge)"   "attestations:write,contents:read,id-token:write,packages:write"
# a called workflow gets no more than its caller grants: cut-release.yml must grant all four
same cut-release-grants-the-callee "$(wf job-permissions "$CUT" release)" "attestations:write,contents:write,id-token:write,packages:write"

# one attest step per pushed image, fed the digest of that image's build step
# shellcheck disable=SC2016
WANT_STEPS='image=bff digest=${{ steps.build-bff.outputs.digest }}
image=web digest=${{ steps.build-web.outputs.digest }}
image=seed digest=${{ steps.build-seed.outputs.digest }}'
same release-attests-each-image "$(wf attest-steps "$REL")"  "$WANT_STEPS"
same edge-attests-each-image    "$(wf attest-steps "$EDGE")" "$WANT_STEPS"

# line_of FILE FIXED-STRING [last] -> first (or last) line number holding the string
line_of() { grep -nF -- "$2" "$1" 2>/dev/null | { if [ "${3:-}" = last ]; then tail -1; else head -1; fi; } | cut -d: -f1; }
# before NAME FILE EARLIER(last occurrence) LATER(first occurrence)
before() {
  local a b; a="$(line_of "$2" "$3" last)"; b="$(line_of "$2" "$4")"
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"
  else bad "$1: ${2#"$ROOT"/} has '$3' at line ${a:-none} and '$4' at line ${b:-none}"; fi
}
# nothing is attested before it is pushed, and nothing is released before it is verified
before release-attest-after-the-last-push "$REL"  'id: build-seed' 'uses: ./.github/actions/attest-image'
before edge-attest-after-the-last-push    "$EDGE" 'id: build-seed' 'uses: ./.github/actions/attest-image'
before release-verified-before-the-release "$REL" 'uses: ./.github/actions/attest-image' 'name: GitHub Release'

# the composite action: SBOM of the pushed digest, provenance + SBOM attested under both
# registry names and stored in the registry, then verified
# shellcheck disable=SC2016
same action-attest-calls "$(wf attest-calls "$ACT")" \
'ghcr.io/${{ github.repository }}-${{ inputs.image }} provenance digest=${{ inputs.digest }} push=true record=false
index.docker.io/x3kcl/process-inspector-${{ inputs.image }} provenance digest=${{ inputs.digest }} push=true record=false
ghcr.io/${{ github.repository }}-${{ inputs.image }} sbom digest=${{ inputs.digest }} push=true record=false
index.docker.io/x3kcl/process-inspector-${{ inputs.image }} sbom digest=${{ inputs.digest }} push=true record=false'
has() { if grep -qF -- "$3" "$2" 2>/dev/null; then ok "$1"; else bad "$1: ${2#"$ROOT"/} lacks '$3'"; fi; }
# shellcheck disable=SC2016
{
has action-sbom-of-the-pushed-digest "$ACT" 'image: ghcr.io/${{ github.repository }}-${{ inputs.image }}@${{ inputs.digest }}'
has action-sbom-is-cyclonedx         "$ACT" 'format: cyclonedx-json'
# on a tag push sbom-action would otherwise attach the file to a release that does not exist yet
has action-sbom-not-a-release-asset  "$ACT" 'upload-release-assets: false'
has action-runs-the-verifier         "$ACT" 'bash scripts/verify-image-attestations.sh "$IMAGE" "$DIGEST"'
has action-verifier-has-a-token      "$ACT" 'GH_TOKEN: ${{ github.token }}'
}
before action-verifies-after-attesting "$ACT" 'uses: actions/attest@' 'scripts/verify-image-attestations.sh'
