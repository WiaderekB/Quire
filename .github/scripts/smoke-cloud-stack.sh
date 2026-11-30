#!/usr/bin/env bash
set -euo pipefail

stack=$1
platform=$2
case "$platform" in
  linux/amd64) architecture=x64 ;;
  linux/arm64) architecture=arm64 ;;
  *) echo "Unsupported test platform: $platform" >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
name="quire-cloud-smoke-${scratch##*.}"
export QUIRE_BIND_ADDRESS=127.0.0.1 QUIRE_PORT=8787 QUIRE_DATA_VOLUME="$name"
export QUIRE_PUBLIC_URL=http://127.0.0.1:8787
email=admin@example.test
password=cloud-test-passphrase

printf 'services:\n  quire-cloud:\n    platform: %s\n' "$platform" > "$scratch/platform.yaml"
compose=(docker compose --project-name "${name,,}" --file "$stack" --file "$scratch/platform.yaml")
cleanup() {
  if [[ $? != 0 ]]; then
    "${compose[@]}" logs --no-color quire-cloud >&2 || true
  fi
  "${compose[@]}" down >/dev/null 2>&1 || true
  docker volume rm "$QUIRE_DATA_VOLUME" >/dev/null 2>&1 || true
  rm -r "$scratch"
}
trap cleanup EXIT

docker volume create "$QUIRE_DATA_VOLUME" >/dev/null

probe() {
  "${compose[@]}" exec -T -e "QA_ARCHITECTURE=$architecture" -e "QA_EMAIL=$email" -e "QA_PASSWORD=$password" \
    quire-cloud node --input-type=module <<'JS'
import assert from "node:assert/strict";

assert.equal(process.arch, process.env.QA_ARCHITECTURE);
const origin = "http://127.0.0.1:8787";
const health = await fetch(origin + "/api/health");
assert.equal(health.status, 200);
assert.equal((await health.json()).status, "ok");
assert.match(await (await fetch(origin)).text(), /Quire Cloud/);
const login = await fetch(origin + "/api/session", {
  method: "POST",
  headers: { Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify({ email: process.env.QA_EMAIL, password: process.env.QA_PASSWORD }),
});
assert.equal(login.status, 200);
assert.equal((await login.json()).account.role, "superuser");
JS
}

export QUIRE_ADMIN_EMAIL="$email" QUIRE_ADMIN_PASSWORD="$password"
"${compose[@]}" up --detach --wait --wait-timeout 100
probe
unset QUIRE_ADMIN_EMAIL QUIRE_ADMIN_PASSWORD
"${compose[@]}" up --detach --force-recreate --wait --wait-timeout 100
probe
