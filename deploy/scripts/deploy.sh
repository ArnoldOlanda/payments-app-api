#!/usr/bin/env bash
# =============================================================================
# Deploy: pinned image tag, backup gate, migrations, health check, auto rollback.
#
# Usage:  IMAGE_TAG=<commit sha> ./scripts/deploy.sh      (CI passes github.sha)
#
# Order (nothing is modified until the backup succeeds):
#   1. docker pull <repo>:<tag>              (fails -> nothing changed)
#   2. verified local DB backup              (fails -> nothing changed)
#   3. point api+migrator at <tag> (compose.override.yaml), run the migrator
#   4. recreate api and wait for "healthy"
#   5. unhealthy -> put the previous tag back and exit 1
# Rollback never reverts the DB schema; the backup from step 2 is the restore point.
# Requires a prior `docker login ghcr.io` (CI does it).
# =============================================================================
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/payments-app}"
cd "$APP_DIR"
# shellcheck source=scripts/deploy-lib.sh
source "$APP_DIR/scripts/deploy-lib.sh"

NEW_TAG="${IMAGE_TAG:-}"
unset IMAGE_TAG
if [ -z "$NEW_TAG" ]; then
  err "IMAGE_TAG is required (CI passes the commit SHA). Nothing was changed."; exit 1
fi
valid_tag "$NEW_TAG" || { err "invalid IMAGE_TAG '$NEW_TAG'. Nothing was changed."; exit 1; }

mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { err "another deploy or rollback is running"; exit 1; }

REPO="$(image_repo)"
PREV_TAG="$(current_tag)"
log "Deploy $REPO: $PREV_TAG -> $NEW_TAG"

log "Pulling $REPO:$NEW_TAG"
if ! docker pull "$REPO:$NEW_TAG"; then
  err "pull failed (is the tag pushed and docker logged in to ghcr.io?). Nothing was changed."; exit 1
fi

log "Pre-deploy DB backup (local dump required, off-site best effort)"
if ! OFFSITE_REQUIRED=0 "$APP_DIR/scripts/backup.sh"; then
  err "backup failed: deploy aborted. Nothing was changed."; exit 1
fi

restore_previous() {
  [ "$PREV_TAG" != "$NEW_TAG" ] || return 0
  warn "putting $PREV_TAG back"
  set_image_tag "$REPO" "$PREV_TAG"
}

set_image_tag "$REPO" "$NEW_TAG"

log "Running migrations"
if ! docker compose up --no-deps --exit-code-from migrator migrator; then
  err "migrator failed; the api was not touched"
  docker compose logs --tail=50 migrator || true
  restore_previous
  exit 1
fi

log "Recreating api"
docker compose up -d --no-deps api
if ! wait_healthy; then
  err "api did not become healthy with $NEW_TAG"
  docker compose logs --tail=50 api || true
  if [ "$PREV_TAG" != "$NEW_TAG" ]; then
    restore_previous
    docker compose up -d --no-deps api
    if wait_healthy; then
      warn "rolled back to $PREV_TAG (DB schema was NOT reverted)"
    else
      err "api is not healthy after rollback to $PREV_TAG either: manual intervention needed"
    fi
  fi
  exit 1
fi

[ "$PREV_TAG" = "$NEW_TAG" ] || save_previous_tag "$PREV_TAG"
docker image prune -f >/dev/null 2>&1 || true
prune_old_images "$REPO" 4 "$NEW_TAG" "$PREV_TAG"
log "Deploy OK: $NEW_TAG (previous: $(previous_tag))"
docker compose ps
