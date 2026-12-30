#!/usr/bin/env bash
# =============================================================================
# Roll the api back to the previous deployed image (or to an explicit tag).
#
# Usage:  ./scripts/rollback.sh [tag]      (default: .deploy/previous_tag)
#
# Only the api image changes. The DB schema is NOT reverted: if the bad release
# ran destructive migrations, restore from backups/ instead.
# =============================================================================
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/payments-app}"
cd "$APP_DIR"
# shellcheck source=scripts/deploy-lib.sh
source "$APP_DIR/scripts/deploy-lib.sh"

mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { err "another deploy or rollback is running"; exit 1; }

REPO="$(image_repo)"
CUR_TAG="$(current_tag)"
TARGET="${1:-$(previous_tag)}"
if [ -z "$TARGET" ]; then err "no previous tag recorded; pass one: ./scripts/rollback.sh <tag>"; exit 1; fi
valid_tag "$TARGET" || { err "invalid tag '$TARGET'"; exit 1; }
if [ "$TARGET" = "$CUR_TAG" ]; then log "already running $TARGET, nothing to do"; exit 0; fi

log "Rollback $REPO: $CUR_TAG -> $TARGET"
if ! docker image inspect "$REPO:$TARGET" >/dev/null 2>&1; then
  docker pull "$REPO:$TARGET" || { err "image $REPO:$TARGET not available. Nothing was changed."; exit 1; }
fi

set_image_tag "$REPO" "$TARGET"
docker compose up -d --no-deps api
if wait_healthy; then
  save_previous_tag "$CUR_TAG"
  log "Rollback OK: running $TARGET (DB schema was NOT reverted)"
  docker compose ps
else
  err "api not healthy with $TARGET; putting $CUR_TAG back"
  set_image_tag "$REPO" "$CUR_TAG"
  docker compose up -d --no-deps api
  wait_healthy || err "api not healthy after restoring $CUR_TAG: manual intervention needed"
  exit 1
fi
