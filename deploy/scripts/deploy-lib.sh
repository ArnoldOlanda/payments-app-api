#!/usr/bin/env bash
# =============================================================================
# Shared helpers for deploy.sh and rollback.sh. Source it, do not run it.
#
# The deployed image tag is persisted in $APP_DIR/compose.override.yaml, which
# `docker compose` merges automatically, so manual compose commands keep the
# same tag as the last good deploy. Nothing outside the compose files and
# $APP_DIR/.deploy/ is read or written here.
# Previous tag (for rollback): $APP_DIR/.deploy/previous_tag
# =============================================================================
APP_DIR="${APP_DIR:-/opt/payments-app}"
STATE_DIR="$APP_DIR/.deploy"
OVERRIDE_FILE="$APP_DIR/compose.override.yaml"
HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-45}"   # x 2s

log()  { echo "[$(date +'%H:%M:%S')] $*"; }
warn() { echo "[$(date +'%H:%M:%S')] WARN: $*" >&2; }
err()  { echo "[$(date +'%H:%M:%S')] ERROR: $*" >&2; }

valid_tag() { [[ "${1:-}" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; }

# Image reference of the api service as compose resolves it (only that field is printed).
api_image() {
  docker compose config --format json \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["api"]["image"])'
}
image_repo() { local i; i="$(api_image)"; echo "${i%:*}"; }
current_tag() { local i; i="$(api_image)"; echo "${i##*:}"; }
previous_tag() { [ -f "$STATE_DIR/previous_tag" ] && tr -d '[:space:]' < "$STATE_DIR/previous_tag" || true; }

# Point api and migrator at <repo>:<tag> (atomic write of the override file).
set_image_tag() { # set_image_tag <repo> <tag>
  local repo="$1" tag="$2" tmp
  valid_tag "$tag" || { err "invalid image tag '$tag'"; return 1; }
  tmp="$(mktemp "$APP_DIR/compose.override.yaml.XXXXXX")"
  cat > "$tmp" <<YAML
# Managed by scripts/deploy.sh and scripts/rollback.sh. Do not edit by hand.
services:
  api:
    image: $repo:$tag
  migrator:
    image: $repo:$tag
YAML
  chmod 644 "$tmp"
  mv "$tmp" "$OVERRIDE_FILE"
}

save_previous_tag() {
  mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
  echo "$1" > "$STATE_DIR/previous_tag"
}

# 0 when the api container reports healthy within HEALTH_ATTEMPTS * 2s.
wait_healthy() {
  local i=0 id status
  while [ "$i" -lt "$HEALTH_ATTEMPTS" ]; do
    id="$(docker compose ps -q api 2>/dev/null || true)"
    if [ -n "$id" ]; then
      status="$(docker inspect --format='{{.State.Health.Status}}' "$id" 2>/dev/null || echo starting)"
      [ "$status" = "healthy" ] && return 0
    fi
    i=$((i + 1)); sleep 2
  done
  return 1
}

# Keep the newest <keep> sha-tagged images of <repo>, plus the two tags given.
prune_old_images() { # prune_old_images <repo> <keep> <tag1> <tag2>
  local repo="$1" keep="$2" t1="$3" t2="$4" n=0 tag
  while read -r tag; do
    [[ "$tag" =~ ^[0-9a-f]{40}$ ]] || continue
    if [ "$tag" = "$t1" ] || [ "$tag" = "$t2" ]; then continue; fi
    n=$((n + 1))
    if [ "$n" -gt "$keep" ]; then docker rmi "$repo:$tag" >/dev/null 2>&1 || true; fi
  done < <(docker images --format '{{.Tag}}' "$repo")
}
