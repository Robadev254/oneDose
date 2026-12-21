#!/usr/bin/env bash
set -euo pipefail
umask 022

release_sha=${1:-}
if [[ $EUID != 0 || $# != 1 || ! $release_sha =~ ^[a-f0-9]{40}$ ]]; then
  echo "Run the installed pilot deploy script as root with one full Git commit SHA." >&2
  exit 2
fi

repo=https://github.com/Robadev254/oneDose.git
root=/opt/onedose
current="$root/current"
node_bin=/opt/node-v24.24.0-linux-x64/bin
ca=/etc/onedose/pilot-ca.crt
origin=https://localhost:8443
build_user=onedose-deploy

as_builder() {
  runuser -u "$build_user" -- env -i HOME=/var/lib/onedose-deploy \
    PATH="$node_bin:/usr/bin:/bin" GIT_TERMINAL_PROMPT=0 "$@"
}

main_head() {
  local refs
  refs=$(as_builder git ls-remote --exit-code "$repo" refs/heads/main) || return
  printf '%s\n' "${refs%%$'\t'*}"
}

web_request() {
  curl -4 -fsS --noproxy '*' --max-time 5 --cacert "$ca" "$origin/$1"
}

wait_for_release() {
  local dir=$1
  for attempt in {1..15}; do
    if web_request api/v1/ready >/dev/null 2>&1 &&
        web_request '' 2>/dev/null | cmp -s "$dir/apps/web/dist/index.html" -; then
      return 0
    fi
    sleep 2
  done
  return 1
}

exec 9>"$root/.pilot-deploy.lock"
flock -w 60 9

if [[ ! -L "$current" || ! -x "$node_bin/node" || ! -r "$ca" ]]; then
  echo "Check the active release symlink, Node installation, and pilot TLS CA." >&2
  exit 1
fi
previous=$(readlink -f "$current")
if [[ $previous != "$root/releases/"* ]]; then
  echo "The active release is outside the pilot release directory." >&2
  exit 1
fi
previous_sha=$(as_builder git -c "safe.directory=$previous" -C "$previous" rev-parse HEAD)
head=$(main_head)
if [[ $release_sha != "$head" ]]; then
  echo "Skipped $release_sha because main is now $head."
  exit 0
fi
if [[ $release_sha == "$previous_sha" ]] && wait_for_release "$previous"; then
  echo "OneDose is already serving $release_sha."
  exit 0
fi

# Check Caddy and the trust chain before changing the live release.
web_request '' >/dev/null

release=$(mktemp -d "$root/releases/$release_sha.XXXXXX")
chown "$build_user" "$release"
chmod 0755 "$release"
as_builder git clone --no-checkout "$repo" "$release"
as_builder git -C "$release" checkout --detach "$release_sha"
cd "$release"
as_builder npm exec --yes --package=pnpm@11.25.0 -- pnpm install --frozen-lockfile --ignore-scripts
as_builder npm exec --yes --package=pnpm@11.25.0 -- pnpm build
if [[ ! -s apps/api/dist/main.js || ! -s apps/web/dist/index.html ]]; then
  echo "The API or frontend build output is missing." >&2
  exit 1
fi

if ! as_builder git diff --quiet "$previous_sha" "$release_sha" -- apps/api/migrations infra/postgres/runtime-grants.sql; then
  echo "Built $release. Schema or database grants changed. Use the pilot maintenance release procedure." >&2
  exit 1
fi

head=$(main_head)
if [[ $release_sha != "$head" ]]; then
  echo "Built $release_sha but skipped activation because main is now $head."
  exit 0
fi
if [[ $(readlink -f "$current") != "$previous" ]]; then
  echo "The active release changed during the build. Retry against the current release." >&2
  exit 1
fi

switch_dir=$(mktemp -d "$root/.pilot-switch.XXXXXX")
verified=false

switch_release() {
  ln -s "$1" "$switch_dir/current" && mv -T "$switch_dir/current" "$current"
}

finish() {
  local result=$?
  trap - EXIT
  set +e
  if [[ $verified == false && $(readlink -f "$current") == "$release" ]]; then
    echo "New release failed verification. Restoring $previous." >&2
    if switch_release "$previous" && systemctl restart onedose-api && wait_for_release "$previous"; then
      echo "Previous release restored and verified." >&2
    else
      echo "Rollback could not be verified. Check onedose-api and Caddy on EC2." >&2
    fi
    result=1
  fi
  rm -f -- "$switch_dir/current"
  rmdir -- "$switch_dir"
  exit "$result"
}

trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
switch_release "$release"
systemctl restart onedose-api
wait_for_release "$release"
verified=true
echo "OneDose is serving $release_sha. Previous release is $previous."
