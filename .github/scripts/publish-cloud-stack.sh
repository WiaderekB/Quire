#!/usr/bin/env bash
set -euo pipefail

stack=$1
source_commit=$2
target=refs/heads/deploy/quire-cloud

if [[ ! "$source_commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Expected a full source commit SHA." >&2
  exit 1
fi

latest_main() {
  git ls-remote origin refs/heads/main | cut -f1
}

current=$(latest_main)
if [[ "$current" != "$source_commit" ]]; then
  echo "A newer main commit is available. Leave the deployed revision in place."
  exit 0
fi

dir=$(mktemp -d)
cleanup() {
  git worktree remove --force "$dir/stack" >/dev/null 2>&1 || true
  rmdir "$dir"
}
trap cleanup EXIT

existing=$(git ls-remote origin "$target")
if [[ -n "$existing" ]]; then
  git fetch --no-tags origin "$target"
  git worktree add --detach "$dir/stack" FETCH_HEAD
else
  git worktree add --detach "$dir/stack" "$source_commit"
  git -C "$dir/stack" switch --orphan quire-cloud-deployment
fi

cp "$stack" "$dir/stack/compose.yaml"
git -C "$dir/stack" add -- compose.yaml
if git -C "$dir/stack" diff --cached --quiet; then
  echo "The deployment Compose is already up to date."
  exit 0
fi
git -C "$dir/stack" -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -m "Deploy Quire Cloud" -m "Source: $source_commit"

if [[ "$(latest_main)" != "$source_commit" ]]; then
  echo "A newer main commit is available. Leave the deployed revision in place."
  exit 0
fi
git push origin "$(git -C "$dir/stack" rev-parse HEAD):$target"
