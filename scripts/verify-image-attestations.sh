#!/usr/bin/env bash
# verify-image-attestations.sh <bff|web|seed> <sha256:digest> — check that a published image
# carries a build-provenance and an SBOM attestation signed by this repository's workflows,
# under BOTH registry names (#887). Four `gh attestation verify` calls; every one must pass.
#
#   GH_TOKEN=... bash scripts/verify-image-attestations.sh bff sha256:0123...
#
# Reads: GITHUB_REPOSITORY (default x3kcl/process-inspector; names the ghcr image and the
#   repository whose workflows must have signed), VERIFY_TRIES (default 3) and VERIFY_INTERVAL
#   (seconds, default 5): an attestation written seconds ago may not be readable at once.
# Needs `gh` with a token, and `docker login` for a registry that is not public.
# Exit: 0 all four verified; 1 at least one did not (a FAIL line names it); 2 usage.
# Selftest: scripts/release-attest-selftest.sh.
set -uo pipefail

IMAGE="${1:-}" DIGEST="${2:-}"
case "$IMAGE" in bff|web|seed) ;; *) IMAGE="" ;; esac
if [ $# -ne 2 ] || [ -z "$IMAGE" ] || ! [[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "usage: verify-image-attestations.sh <bff|web|seed> <sha256:digest>" >&2
  exit 2
fi

REPO="${GITHUB_REPOSITORY:-x3kcl/process-inspector}"
TRIES="${VERIFY_TRIES:-3}"
INTERVAL="${VERIFY_INTERVAL:-5}"

fail=0
for ref in "oci://ghcr.io/$REPO-$IMAGE@$DIGEST" "oci://docker.io/x3kcl/process-inspector-$IMAGE@$DIGEST"; do
  for type in https://slsa.dev/provenance/v1 https://cyclonedx.org/bom; do
    try=1
    until out="$(gh attestation verify "$ref" --repo "$REPO" --predicate-type "$type" 2>&1)"; do
      if [ "$try" -ge "$TRIES" ]; then
        echo "FAIL $ref has no verified $type attestation from $REPO"
        printf '%s\n' "$out" | sed 's/^/     /'
        fail=1
        continue 2
      fi
      try=$((try + 1))
      sleep "$INTERVAL"
    done
    echo "ok   $ref $type"
  done
done
exit "$fail"
