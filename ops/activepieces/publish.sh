#!/usr/bin/env bash
set -euo pipefail
[[ "$ARCHIVE" =~ ^[a-f0-9]{64}$ && "$SCANNED" == "$ARCHIVE" ]]
echo "$ARCHIVE  $RUNNER_TEMP/image.tar" | sha256sum --check
image="activepieces:$GITHUB_SHA"
docker load -i "$RUNNER_TEMP/image.tar" >/dev/null
test "$(docker image inspect "$image" -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}')" = "$GITHUB_SHA"
registry="$AP_ACCOUNT.dkr.ecr.ap-south-1.amazonaws.com"
target="$registry/karta-activepieces-prod:main-$GITHUB_SHA-$GITHUB_RUN_ID"
docker tag "$image" "$target"
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry" >/dev/null
trap 'docker logout "$registry" >/dev/null' EXIT
docker push "$target" >/dev/null
