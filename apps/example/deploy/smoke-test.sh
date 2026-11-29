#!/usr/bin/env bash
# Runs the example image the way kubernetes.yaml does (prod profile,
# read-only root filesystem, no capabilities, API keys from mounted files)
# and checks that it serves requests and shuts down cleanly.
#
#   docker build -f apps/example/Dockerfile -t example-projects .
#   apps/example/deploy/smoke-test.sh [image]
set -euo pipefail

image="${1:-example-projects}"
name="example-projects-smoke-$$"
api="http://127.0.0.1:3000"
management="http://127.0.0.1:8081"

secrets="$(mktemp -d)"
printf 'smoke-key-ada' > "$secrets/ada"
printf 'smoke-key-grace' > "$secrets/grace"
chmod 755 "$secrets"
chmod 644 "$secrets"/*

cleanup() {
  docker rm --force "$name" > /dev/null 2>&1 || true
  rm -rf -- "$secrets"
}
trap cleanup EXIT

fail() {
  echo "✗ $*" >&2
  echo '--- container logs' >&2
  docker logs "$name" >&2 || true
  exit 1
}

# Asserts that a request returns the expected status code.
expect() {
  local status=$1
  shift
  local actual
  actual=$(curl --silent --output /dev/null --write-out '%{http_code}' "$@")
  [ "$actual" = "$status" ] || fail "expected $status, got $actual: curl $*"
  echo "✓ $status ${*: -1}"
}

docker run --detach --name "$name" \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  --env PORT=3000 --env HEALTH_PORT=8081 \
  --env CORS_ORIGINS=https://app.example.com \
  --env OTLP_TRACES_URL= --env RUN_JOBS=true \
  --volume "$secrets:/var/run/secrets/api-keys:ro" \
  --publish 127.0.0.1:3000:3000 --publish 127.0.0.1:8081:8081 \
  "$image" > /dev/null

for _ in $(seq 1 30); do
  curl --silent --fail "$management/readyz" > /dev/null && break
  [ "$(docker inspect --format '{{.State.Running}}' "$name")" = true ] ||
    fail 'the container exited during startup'
  sleep 1
done

expect 200 "$management/livez"
expect 200 "$management/readyz"
expect 200 "$management/metrics"
expect 200 "$api/api/projects"
expect 401 --header 'x-api-key: wrong' "$api/api/me"
expect 200 --header 'x-api-key: smoke-key-ada' "$api/api/me"
expect 201 --header 'x-api-key: smoke-key-ada' \
  --header 'content-type: application/json' \
  --data '{"name":"Smoke test"}' "$api/api/projects"

logs=$(docker logs "$name" 2>&1)
grep --quiet '"transport":"uws"' <<< "$logs" ||
  fail 'the HTTP server is not on the uws transport'
echo '✓ uws transport'
if grep --quiet --extended-regexp '"level":"(warn|error|fatal)"' <<< "$logs"; then
  fail 'warnings or errors were logged'
fi
echo '✓ no warnings or errors logged'

# SIGTERM: the prod profile waits 5 seconds (shutdownDelay), then stops.
docker stop --time 30 "$name" > /dev/null
code=$(docker inspect --format '{{.State.ExitCode}}' "$name")
[ "$code" = 0 ] || fail "exited with code $code after SIGTERM"
docker logs "$name" 2>&1 | grep --quiet '"msg":"Stopped"' ||
  fail 'shutdown did not complete'
echo '✓ graceful shutdown, exit code 0'
