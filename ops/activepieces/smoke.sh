#!/usr/bin/env bash
# This job has no cloud identity. Both containers share the same network as on ECS.
set -euo pipefail
image="activepieces:$GITHUB_SHA"
test "$(git -C source rev-parse HEAD)" = "$GITHUB_SHA"
test -f source/packages/pieces/custom/karta-action/package.json
test -f source/packages/pieces/custom/karta-voice-call/package.json
docker build --pull --platform linux/amd64 --provenance=false --sbom=false --label "org.opencontainers.image.revision=$GITHUB_SHA" -t "$image" source
docker run --rm --network none "$image" node -e '
  const fs = require("node:fs");
  for (const path of ["api","worker"]) fs.accessSync("packages/server/"+path+"/dist/src/bootstrap.js");
  const migrations = require("./packages/server/api/dist/src/migration-manifest.json");
  if (!migrations.includes("AddKartaVoiceCall1889000000000")) process.exit(1);
  for (const piece of ["karta-voice-call","karta-action"]) {
    const root = "./packages/pieces/custom/"+piece+"/";
    fs.accessSync(root + require(root + "package.json").main);
  }
'
cleanup() {
  docker rm -f ap-worker ap-app ap-pg ap-redis >/dev/null 2>&1 || true
  docker network rm ap-smoke >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create ap-smoke >/dev/null
password=$(openssl rand -hex 18)
jwt=$(openssl rand -hex 32)
docker run -d --name ap-pg --network ap-smoke -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=activepieces pgvector/pgvector:pg16
docker run -d --name ap-redis --network ap-smoke redis:7-alpine redis-server --maxmemory-policy noeviction
for _ in {1..60}; do
  if docker exec ap-pg pg_isready -h 127.0.0.1 -U postgres -d activepieces >/dev/null; then break; fi
  sleep 2
done
docker exec ap-pg pg_isready -h 127.0.0.1 -U postgres -d activepieces
common=(-e AP_ENVIRONMENT=prod -e AP_EXECUTION_MODE=SANDBOX_CODE_ONLY -e AP_NETWORK_MODE=STRICT
        -e AP_WORKER_CONCURRENCY=1 -e AP_TELEMETRY_ENABLED=false -e AP_FRONTEND_URL=http://127.0.0.1:8080)
docker run -d --name ap-app --network ap-smoke "${common[@]}" -e AP_CONTAINER_TYPE=APP -e AP_PORT=8080 \
  -e AP_EDITION=ce -e AP_DB_TYPE=POSTGRES -e AP_POSTGRES_URL="postgres://postgres:$password@ap-pg:5432/activepieces" \
  -e AP_REDIS_TYPE=STANDALONE -e AP_REDIS_URL=redis://ap-redis:6379 -e AP_PIECES_SYNC_MODE=NONE \
  -e AP_JWT_SECRET="$jwt" -e AP_ENCRYPTION_KEY="$(openssl rand -hex 16)" -e AP_QUEUE_UI_ENABLED=false "$image"
probe() {
  for _ in {1..120}; do
    test "$(docker inspect -f '{{.State.Running}}' "$1")" = true || return 1
    if docker exec "$1" curl --max-time 4 -fsS "http://127.0.0.1:$2" >/dev/null 2>&1; then return 0; fi
    sleep 3
  done
  return 1
}
probe ap-app 8080/api/v1/health
# Use the same JWT claim shape as docker-entrypoint.sh, without giving the worker the signing key.
worker_token=$(docker exec ap-app node -e 'process.stdout.write(require("jsonwebtoken").sign(
  {id:require("node:crypto").randomUUID(),type:"WORKER"}, process.env.AP_JWT_SECRET,
  {expiresIn:"1h",keyid:"1",algorithm:"HS256",issuer:"activepieces"}))')
docker run -d --name ap-worker --network container:ap-app "${common[@]}" -e AP_CONTAINER_TYPE=WORKER \
  -e AP_WORKER_TOKEN="$worker_token" -e AP_PORT=8081 "$image"
probe ap-worker 8081/worker/health
probe ap-app 8080/api/v1/health
docker save "$image" -o "$RUNNER_TEMP/image.tar"
echo "archive=$(sha256sum "$RUNNER_TEMP/image.tar" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
