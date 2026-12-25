#!/usr/bin/env bash
# release-body.sh <tag> <owner/repo> <bff-digest> <web-digest> — prints the GitHub Release body
# (the text above GitHub's generated notes, which .github/release.yml groups by label). release.yml renders it to a file, checks it with
# scripts/check-release-body.sh and hands it to the release step as body_path.
#
# <tag> is the git tag (v1.2.3); the image tag is the same without the leading v (issue #200).
set -euo pipefail
[ $# -eq 4 ] || { echo "usage: release-body.sh <tag> <owner/repo> <bff-digest> <web-digest>" >&2; exit 2; }
TAG="$1" REPO="$2" BFF_DIGEST="$3" WEB_DIGEST="$4"
VERSION="${TAG#v}"

cat <<BODY
Pull the images (set the version you want, or omit \`PI_VERSION\` for \`latest\`; \`INSPECTOR_DEV_PASSWORD\` is the sign-in password and has no default):
\`\`\`bash
curl -LO https://github.com/$REPO/releases/download/$TAG/docker-compose.release.yml
PI_VERSION=$VERSION INSPECTOR_DEV_PASSWORD=pick-one docker compose -f docker-compose.release.yml up -d
\`\`\`
Images (published to both registries — compose defaults to Docker Hub, override with \`PI_REGISTRY\`):
- Docker Hub: \`docker.io/x3kcl/process-inspector-bff\` · \`docker.io/x3kcl/process-inspector-web\`
- GHCR: \`ghcr.io/$REPO-bff\` · \`ghcr.io/$REPO-web\`

Digests (issue #92 — pin these, not the floating \`$VERSION\`/\`latest\` tag, for anything that must stay attributable to this exact build):
- \`ghcr.io/$REPO-bff@$BFF_DIGEST\`
- \`ghcr.io/$REPO-web@$WEB_DIGEST\`

### Upgrade notes
Read the section for this release in [CHANGELOG.md](https://github.com/$REPO/blob/$TAG/CHANGELOG.md) before you upgrade: it lists what changes for a running deployment.
BODY
