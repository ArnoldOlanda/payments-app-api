#!/usr/bin/env bash
# =============================================================================
# PostgreSQL backup: verified local dump + optional encrypted off-site copy.
#   - Local:    $BACKUP_DIR/postgres_YYYYmmdd_HHMMSS.sql.gz (kept RETENTION_DAYS)
#   - Off-site: rclone remote $OFFSITE_REMOTE (e.g. "r2-crypt:"),
#               used only when that remote exists in rclone.conf. Kept
#               OFFSITE_RETENTION_DAYS.
# Exit code != 0 when the local dump is invalid OR the off-site upload fails.
# Cron (as user deploy):  0 3 * * * /opt/payments-app/scripts/backup.sh
# Restore: see README of this script's header in docs, or:
#   gunzip -c FILE | docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
# =============================================================================
set -euo pipefail
umask 077
# cron runs with a minimal PATH; rclone lives in /usr/local/bin.
PATH="/usr/local/bin:/usr/bin:/bin:${PATH:-}"

APP_DIR="${APP_DIR:-/opt/payments-app}"
cd "$APP_DIR"

# Healthchecks.io monitoring: only when HEALTHCHECK=1 (set in the crontab, not by deploy.sh).
# The ping URL is a secret: it lives in .backup.env (600) and is never logged.
HC_PING_URL=""
if [ "${HEALTHCHECK:-0}" = "1" ] && [ -r .backup.env ]; then
  HC_PING_URL="$(grep -E ^HC_PING_URL= .backup.env | head -n1 | cut -d= -f2- || true)"
fi
# A failed ping must never fail the backup itself.
hc_ping() {
  [ -n "$HC_PING_URL" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${HC_PING_URL}$1" >/dev/null || echo "WARN: healthcheck ping  failed" >&2
  return 0
}
on_exit() {
  local rc=$?
  if [ -n "${PARTIAL:-}" ]; then rm -f "$PARTIAL"; fi
  if [ "$rc" -eq 0 ]; then hc_ping ""; else hc_ping "/fail"; fi
}
trap on_exit EXIT
hc_ping "/start"

# Read only the variables we need: .env is not safe to `source` (unquoted values).
env_value() { grep -E "^$1=" .env | head -n1 | cut -d= -f2- || true; }
POSTGRES_USER="${POSTGRES_USER:-$(env_value POSTGRES_USER)}"
POSTGRES_DB="${POSTGRES_DB:-$(env_value POSTGRES_DB)}"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_DB="${POSTGRES_DB:-payments}"

BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
OFFSITE_REMOTE="${OFFSITE_REMOTE:-r2-crypt:}"
OFFSITE_RETENTION_DAYS="${OFFSITE_RETENTION_DAYS:-30}"
MIN_BYTES="${MIN_BYTES:-1024}"

log() { echo "[$(date +'%Y-%m-%d %H:%M:%S')] $*"; }

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

FILE="$BACKUP_DIR/postgres_$(date +%Y%m%d_%H%M%S).sql.gz"
PARTIAL="$FILE.partial"

log "Dumping $POSTGRES_DB -> $FILE"
# No -t: a TTY rewrites \n as \r\n and corrupts the dump.
docker compose exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --clean --if-exists \
  | gzip > "$PARTIAL"

# Verify before publishing: gzip integrity, minimum size, complete pg_dump footer.
gzip -t "$PARTIAL"
SIZE=$(stat -c %s "$PARTIAL")
if [ "$SIZE" -lt "$MIN_BYTES" ]; then
  log "ERROR: backup too small ($SIZE bytes)"; exit 1
fi
if ! gunzip -c "$PARTIAL" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
  log "ERROR: dump has no completion footer"; exit 1
fi
mv "$PARTIAL" "$FILE"
log "Local backup OK ($(du -h "$FILE" | cut -f1))"

# Retention (local): only after the new backup is verified and in place.
find "$BACKUP_DIR" -name 'postgres_*.sql.gz' -mtime +"$RETENTION_DAYS" -delete

# Off-site copy (encrypted by the rclone crypt remote).
REMOTE_NAME="${OFFSITE_REMOTE%%:*}"
if command -v rclone >/dev/null 2>&1 && rclone listremotes | grep -qx "$REMOTE_NAME:"; then
  log "Uploading to $OFFSITE_REMOTE"
  if rclone copy "$FILE" "$OFFSITE_REMOTE" --retries 3     && rclone delete "$OFFSITE_REMOTE" --min-age "${OFFSITE_RETENTION_DAYS}d"; then
    log "Off-site copy OK"
  elif [ "${OFFSITE_REQUIRED:-1}" = "1" ]; then
    log "ERROR: off-site upload failed (local backup kept)"; exit 1
  else
    log "WARN: off-site upload failed; local backup kept (OFFSITE_REQUIRED=0)"
  fi
else
  # Off-site is mandatory by default so a missing rclone/remote cannot fail silently.
  if [ "${OFFSITE_REQUIRED:-1}" = "1" ]; then
    log "ERROR: off-site remote '$REMOTE_NAME' not available (local backup kept)"
    exit 1
  fi
  log "WARN: off-site remote '$REMOTE_NAME' not configured; local backup only"
fi

date +%s > "$BACKUP_DIR/last_success"
