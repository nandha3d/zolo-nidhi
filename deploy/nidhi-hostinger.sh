#!/usr/bin/env bash
# Install as a root-owned forced SSH command. No arguments, paths or scripts from CI.
set -euo pipefail
umask 077
sha=${SSH_ORIGINAL_COMMAND:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || exit 64
base=/opt/nidhi-releases/ci
mkdir -p "$base"
exec 9>"$base/lock"
flock -w 1800 9
repo=https://github.com/nandha3d/zolo-nidhi.git
latest() { [[ $(git ls-remote "$repo" refs/heads/main | cut -f1) == "$sha" ]]; }
latest || { echo 'Superseded release'; exit 0; }
api=https://api.github.com/repos/nandha3d/zolo-nidhi
curl -fsS --retry 3 "$api/commits/$sha/pulls" | python3 -c '
import json,sys
sys.exit(not any(p["merged_at"] and p["base"]["ref"]=="main" and p["merge_commit_sha"]==sys.argv[1] for p in json.load(sys.stdin)))' "$sha"
# Only a successful aggregate check from GitHub Actions can authorize this SHA.
curl -fsS --retry 3 "$api/commits/$sha/check-runs?per_page=100" | python3 -c '
import json,sys
checks=json.load(sys.stdin)["check_runs"]
sys.exit(not any(c["name"]=="Nidhi backend, migrated MySQL & build checks" and c["app"]["slug"]=="github-actions" and c["conclusion"]=="success" for c in checks))'
envfile=/opt/nidhicore-demo/.env.hosted-demo
app=nidhicore-demo-app-1
previous=$(docker inspect "$app" --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
[[ $previous == /opt/nidhi-releases/* && -f $previous/docker-compose.vps-nginx.yml ]]
work=$(mktemp -d "$base/$sha.XXXXXX")
cd "$work"
git clone --quiet --depth 1 --branch main "$repo" .
[[ $(git rev-parse HEAD) == "$sha" ]]
dc() { docker compose -p nidhicore-demo --env-file "$envfile" -f docker-compose.vps-nginx.yml "$@"; }
dc --profile ops build app ops >build.log 2>&1 || { echo 'Build failed. Review private VPS build.log'; exit 1; }
# No database resets, automatic schema changes or account seeding.
dc --profile ops run --rm --no-deps -T ops npx --no-install prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code >schema.log 2>&1 || { echo 'Schema check failed. Review private VPS schema.log'; exit 1; }
latest || { echo 'Superseded release'; exit 0; }
old=$(docker inspect "$app" --format '{{.Image}}')
docker tag "$old" nidhicore-demo-app:previous
healthy() {
  dc up -d --no-deps --no-build --wait --wait-timeout 180 app &&
  [[ $(curl -sS --retry 3 --max-time 20 -o /dev/null -w '%{http_code}' https://nidhi.zolofunds.com/nidhi/login) == 200 ]]
}
if ! healthy; then
  echo 'Health check failed. Restoring previous release.'
  docker tag "$old" nidhicore-demo-app:latest
  cd "$previous"
  healthy
  exit 1
fi
printf '%s\n' "$sha" > "$base/deployed-commit"
echo "Healthy release $sha"
