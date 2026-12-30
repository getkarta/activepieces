#!/usr/bin/env bash
set -euo pipefail
image="activepieces:$GITHUB_SHA"
test "$(git -C source rev-parse HEAD)" = "$GITHUB_SHA"
test -f source/packages/pieces/custom/karta-action/package.json
test -f source/packages/pieces/custom/karta-voice-call/package.json
docker build --pull --platform linux/amd64 --provenance=false --sbom=false --label "org.opencontainers.image.revision=$GITHUB_SHA" -t "$image" source
jwt=$(openssl rand -hex 32)
worker_token=$(docker run --rm --network none -e AP_JWT_SECRET="$jwt" "$image" node -e '
  const fs = require("node:fs");
  for (const path of ["api","worker"]) fs.accessSync("packages/server/"+path+"/dist/src/bootstrap.js");
  const migrations = require("./packages/server/api/dist/src/migration-manifest.json");
  if (!migrations.includes("AddKartaVoiceCall1889000000000")) process.exit(1);
  for (const piece of ["karta-voice-call","karta-action"]) {
    const root = "./packages/pieces/custom/"+piece+"/";
    fs.accessSync(root + require(root + "package.json").main);
  }
  process.stdout.write(require("jsonwebtoken").sign(
    {id:require("node:crypto").randomUUID(),type:"WORKER"}, process.env.AP_JWT_SECRET,
    {expiresIn:"1h",keyid:"1",algorithm:"HS256",issuer:"activepieces"}))
')
test -n "$worker_token"
cleanup() {
  docker rm -f ap-app ap-pg ap-redis >/dev/null 2>&1 || true
  docker network rm ap-smoke >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create ap-smoke >/dev/null
password=$(openssl rand -hex 18)
docker run -d --name ap-pg --network ap-smoke -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=activepieces pgvector/pgvector:pg16
docker run -d --name ap-redis --network ap-smoke redis:7-alpine redis-server --maxmemory-policy noeviction
for _ in {1..60}; do
  if docker exec ap-pg pg_isready -h 127.0.0.1 -U postgres -d activepieces >/dev/null; then break; fi
  sleep 2
done
docker exec ap-pg pg_isready -h 127.0.0.1 -U postgres -d activepieces
docker run -d --name ap-app --network ap-smoke -e AP_CONTAINER_TYPE=WORKER_AND_APP -e AP_PORT=8080 \
  -e AP_ENVIRONMENT=prod -e AP_EXECUTION_MODE=SANDBOX_CODE_ONLY -e AP_NETWORK_MODE=STRICT \
  -e AP_WORKER_TOKEN="$worker_token" -e AP_WORKER_CONCURRENCY=1 -e AP_TELEMETRY_ENABLED=false \
  -e AP_FRONTEND_URL=http://127.0.0.1:8080 -e AP_LOG_LEVEL=info -e AP_LOG_SAMPLE_RATE_INFO=100 \
  -e AP_EDITION=ce -e AP_DB_TYPE=POSTGRES -e AP_POSTGRES_URL="postgres://postgres:$password@ap-pg:5432/activepieces" \
  -e AP_REDIS_TYPE=STANDALONE -e AP_REDIS_URL=redis://ap-redis:6379 -e AP_PIECES_SYNC_MODE=NONE \
  -e AP_JWT_SECRET="$jwt" -e AP_ENCRYPTION_KEY="$(openssl rand -hex 16)" -e AP_QUEUE_UI_ENABLED=false "$image"
combined_ready() {
  for _ in {1..120}; do
    test "$(docker inspect -f '{{.State.Running}}' ap-app)" = true || return 1
    if docker exec ap-app curl --max-time 4 -fsS http://127.0.0.1:8080/api/v1/health >/dev/null 2>&1 &&
       docker logs ap-app 2>&1 | awk '
         /Starting poll loops/ { polling=1 }
         /Disconnected from API server|Polling workers crashed unexpectedly/ { polling=0 }
         END { exit !polling }
       '; then
      return 0
    fi
    sleep 3
  done
  return 1
}
combined_ready || { echo "Combined container failed API health or worker polling" >&2; exit 1; }
docker save "$image" -o "$RUNNER_TEMP/image.tar"
echo "archive=$(sha256sum "$RUNNER_TEMP/image.tar" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
