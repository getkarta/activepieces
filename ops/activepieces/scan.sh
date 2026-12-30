#!/usr/bin/env bash
# Fresh Linux runner with no cloud permissions or feature checkout.
set -euo pipefail
cd "$RUNNER_TEMP"
version=0.124.0
checksum=eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe
curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --retry 3 \
  "https://github.com/anchore/grype/releases/download/v$version/grype_${version}_linux_amd64.tar.gz" -o grype.tar.gz
echo "$checksum  grype.tar.gz" | sha256sum --check
tar -xzf grype.tar.gz grype
./grype db update
./grype "docker-archive:$RUNNER_TEMP/image.tar" --fail-on high -o json > findings.json
jq -e '.matches | type == "array" and all(.[]; .vulnerability.severity != "High" and .vulnerability.severity != "Critical")' findings.json
echo "archive=$(sha256sum image.tar | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
jq -c --arg version "$version" '{
  status: "COMPLETE", scanner: "grype", version: $version,
  counts: {
    HIGH: ([.matches[].vulnerability.severity | select(. == "High")] | length),
    CRITICAL: ([.matches[].vulnerability.severity | select(. == "Critical")] | length)
  }
}' findings.json | sed 's/^/report=/' >> "$GITHUB_OUTPUT"
